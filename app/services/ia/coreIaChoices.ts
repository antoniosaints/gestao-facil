import { randomUUID } from "node:crypto";
import type { CustomData } from "../../helpers/getCustomRequest";
import type {
  ActionStore,
  CoreIaActions,
  PreparedAction,
  StoredAction,
} from "./coreIaActions";
import {
  CoreIaChoiceRequired,
  type CoreIaChoice,
  type CoreIaChoiceKind,
  type CoreIaChoiceSnapshot,
  type CoreIaChoiceSpec,
} from "./coreIaChoiceSpec";
import {
  searchCoreIaProducts,
  coreIaProductSearchTerms,
} from "./coreIaProductSearch";
import { textOnlyHistory } from "./coreIaProtocol";
import {
  requiredToolPermission,
  type WriteToolName,
  validateWrite,
} from "./coreIaToolPolicy";
import { rememberCoreIaDraft, type CoreIaTask } from "./coreIaTasks";

type ChoiceRecord = { id: number; nome: string; [key: string]: any };
type Dependencies = {
  db: any;
  store: ActionStore;
  actions: CoreIaActions;
  authorize(request: CustomData, level: number): Promise<boolean>;
  authorizeTool?(request: CustomData, name: string, args?: unknown): Promise<void>;
  accessFingerprint?(request: CustomData): Promise<string>;
  prepare(
    name: WriteToolName,
    args: unknown,
    request: CustomData,
  ): Promise<PreparedAction>;
  resume(
    snapshot: CoreIaChoiceSnapshot,
    record: ChoiceRecord,
    kind: CoreIaChoiceKind,
    request: CustomData,
  ): Promise<any>;
};
const labels = {
  produto: "produto",
  cliente: "cliente",
  servico: "serviço",
  conta: "conta financeira",
};
const key = (r: CustomData, id: string) =>
  `core-ia:choice:${r.contaId}:${r.userId}:${id}`;
function failure(message: string, status = 422): never {
  throw Object.assign(new Error(message), { status });
}
const number = (value: any) => Number(value).toLocaleString("pt-BR");
const money = (value: any) =>
  Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
function option(kind: CoreIaChoiceKind, row: ChoiceRecord) {
  const extra =
    kind === "produto"
      ? [
          row.nomeVariante !== "Padrão" ? row.nomeVariante : "",
          row.codigo,
          `Estoque: ${number(row.estoque)}`,
          money(row.preco),
        ]
      : kind === "servico"
        ? [money(row.preco)]
        : [row.Uid];
  return {
    id: row.id,
    label: [row.nome, ...extra].filter(Boolean).join(" · "),
  };
}
export class CoreIaChoices {
  constructor(private deps: Dependencies) {}
  private async access(spec: CoreIaChoiceSpec, request: CustomData, snapshot?: CoreIaChoiceSnapshot) {
    const tool = spec.action?.name ?? snapshot?.task?.tool ?? snapshot?.writeTool;
    const lookup = spec.kind === "produto" && tool === "createVendaNova" ? "selecionarProdutoVenda"
      : { produto: "getProdutosSistema", cliente: "getClientesSistema", servico: "getServicosSistema", conta: "selecionarContaFinanceira" }[spec.kind];
    await this.deps.authorizeTool?.(request, lookup);
    if (tool) await this.deps.authorizeTool?.(request, tool, snapshot?.task?.args ?? spec.action?.args);
    const level = Math.max(
      lookup === "selecionarProdutoVenda" ? 2 : spec.kind === "conta" ? 3 : requiredToolPermission(lookup),
      spec.action ? requiredToolPermission(spec.action.name) : 0,
      snapshot?.writeTool ? requiredToolPermission(snapshot.writeTool) : 0,
    );
    if (!(await this.deps.authorize(request, level)))
      failure("Você não tem permissão para esta seleção.", 403);
  }
  async create(
    spec: CoreIaChoiceSpec,
    request: CustomData,
    snapshot: CoreIaChoiceSnapshot,
  ): Promise<CoreIaChoice> {
    await this.access(spec, request, snapshot);
    if (this.deps.accessFingerprint) snapshot = { ...snapshot, accessFingerprint: await this.deps.accessFingerprint(request) };
    if (spec.action && snapshot.task) spec = { ...spec, action: { ...spec.action, args: rememberCoreIaDraft(snapshot.task, spec.action.name, spec.action.args) } };
    const id = randomUUID(),
      expiresAt = new Date(Date.now() + 600000).toISOString();
    const fields: CoreIaChoice["fields"] =
      spec.action?.name === "createReposicaoEstoqueProduto"
        ? [
            {
              name: "quantidade",
              label: "Quantidade de entrada",
              type: "number",
              required: true,
              value: spec.action.args.quantidade,
            },
            {
              name: "valor",
              label: "Custo unitário (opcional)",
              type: "number",
              required: false,
              value: spec.action.args.valor,
            },
            {
              name: "nota",
              label: "Nota fiscal (opcional)",
              type: "text",
              required: false,
              value: spec.action.args.nota,
            },
          ]
        : [];
    const choice: CoreIaChoice = {
      id,
      kind: spec.kind,
      title: `Selecionar ${labels[spec.kind]}`,
      query: String(spec.query ?? "").slice(0, 180),
      expiresAt,
      fields,
    };
    await this.deps.store.put(key(request, id), {
      id,
      name: "core_lookup",
      title: choice.title,
      fields: [],
      state: "pending",
      expiresAt,
      args: { spec, snapshot, choice },
    });
    return choice;
  }
  async reply(
    spec: CoreIaChoiceSpec,
    request: CustomData,
    snapshot: CoreIaChoiceSnapshot,
  ) {
    const choice = await this.create(spec, request, snapshot);
    const reply =
      spec.action?.name === "createReposicaoEstoqueProduto"
        ? "Escolha o produto e confira a quantidade de entrada. Depois vou preparar a revisão para você confirmar."
        : `Escolha ${spec.kind === "conta" ? "a" : "o"} ${labels[spec.kind]} nos resultados abaixo para continuar.`;
    return {
      reply,
      selections: [choice],
      pendingActions: [],
      history: textOnlyHistory([
        ...snapshot.history,
        { role: "user", parts: [{ text: snapshot.prompt }] },
        { role: "model", parts: [{ text: reply }] },
      ]),
    };
  }
  private async load(id: string, request: CustomData) {
    const saved = await this.deps.store.get(key(request, id));
    if (
      !saved ||
      saved.name !== "core_lookup" ||
      Date.parse(saved.expiresAt) < Date.now()
    )
      failure("Esta seleção expirou. Faça a busca novamente.", 410);
    await this.access(saved.args.spec, request, saved.args.snapshot);
    if (this.deps.accessFingerprint && saved.args.snapshot.accessFingerprint !== await this.deps.accessFingerprint(request)) {
      saved.args.snapshot.history = [];
      saved.args.snapshot.selectedRecords = [];
      if (saved.args.snapshot.task) {
        saved.args.snapshot.task.history = [];
        saved.args.snapshot.task.selected = [];
      }
    }
    return saved;
  }
  private async records(
    kind: CoreIaChoiceKind,
    request: CustomData,
    search: string,
    id?: number,
    page = 1,
  ) {
    const db = this.deps.db,
      where: any = { contaId: request.contaId };
    if (kind === "conta") where.finalidade = "OPERACIONAL";
    if (id !== undefined) where.id = id;
    const productSelect = {
      id: true,
      nome: true,
      nomeVariante: true,
      codigo: true,
      estoque: true,
      preco: true,
    };
    const terms = coreIaProductSearchTerms(search);
    const simpleProductSearch =
      !search || (terms.length === 1 && /^[\p{L}]{3,}$/u.test(terms[0]));
    if (kind === "produto" && id === undefined && !simpleProductSearch) {
      const found = await searchCoreIaProducts(
        db,
        request.contaId,
        search,
        200,
      );
      return {
        rows: found.produtos.slice((page - 1) * 20, page * 20),
        hasMore: found.produtos.length > page * 20,
      };
    }
    if (search && id === undefined) {
      const terms = search.trim().split(/\s+/).slice(0, 12);
      where.AND =
        kind === "produto"
          ? coreIaProductSearchTerms(search).map((term) => ({
              OR: [
                { nome: { contains: term } },
                { nomeVariante: { contains: term } },
                { codigo: { contains: term } },
                { Uid: { contains: term } },
                { ProdutoBase: { nome: { contains: term } } },
                { ProdutoBase: { Uid: { contains: term } } },
              ],
            }))
          : terms.map((term) => ({ nome: { contains: term } }));
    }
    const table =
      kind === "produto"
        ? db.produto
        : kind === "cliente"
          ? db.clientesFornecedores
          : kind === "servico"
            ? db.servicos
            : db.contasFinanceiro;
    const select =
      kind === "produto"
        ? productSelect
        : kind === "cliente"
          ? { id: true, nome: true, Uid: true }
          : kind === "servico"
            ? { id: true, nome: true, preco: true }
            : { id: true, nome: true };
    const rows = await table.findMany({
      where,
      select,
      orderBy: [{ nome: "asc" }, { id: "asc" }],
      take: id === undefined ? 21 : 1,
      skip: id === undefined ? (page - 1) * 20 : 0,
    });
    return { rows: rows.slice(0, 20), hasMore: rows.length > 20 };
  }
  async lookup(
    args: { choiceId: string; search: string; page: number; id?: number },
    request: CustomData,
  ): Promise<{ results: { id: number; label: string }[]; hasMore: boolean }> {
    const saved = await this.load(args.choiceId, request);
    if (saved.state !== "pending")
      failure("Esta seleção já foi encerrada.", 410);
    const found = await this.records(
      saved.args.spec.kind,
      request,
      args.search,
      args.id,
      args.page,
    );
    return {
      results: found.rows.map((r: ChoiceRecord) =>
        option(saved.args.spec.kind, r),
      ),
      hasMore: found.hasMore,
    };
  }
  async select(
    input: {
      choiceId: string;
      decision: "select" | "cancel";
      recordId?: number;
      values?: { quantidade?: number; valor?: number; nota?: string };
    },
    request: CustomData,
    task?: CoreIaTask,
  ) {
    const saved = await this.load(input.choiceId, request);
    if (saved.state === "done") return saved.args.result;
    if (saved.state !== "pending")
      failure("Esta seleção está sendo processada. Aguarde.", 409);
    const spec = saved.args.spec as CoreIaChoiceSpec,
      snapshot = saved.args.snapshot as CoreIaChoiceSnapshot;
    if (task) {
      if (snapshot.task?.id !== task.id) failure("Seleção de outra tarefa.", 409);
      snapshot.task = task;
    }
    let record: ChoiceRecord | undefined;
    let args: any;
    if (input.decision === "select") {
      if (!input.recordId) failure("Escolha uma opção antes de continuar.");
      record = (await this.records(spec.kind, request, "", input.recordId))
        .rows[0];
      if (!record)
        failure(
          "A opção escolhida não está disponível nesta conta. Faça outra seleção.",
        );
      if (snapshot.task) {
        snapshot.task.selected = [...snapshot.task.selected.filter(r => !(r.kind === spec.kind && r.id === record!.id)), { kind: spec.kind, id: record!.id, nome: record!.nome, nomeVariante: record!.nomeVariante, codigo: record!.codigo }];
      }
      if (spec.action) {
        args = structuredClone(spec.action.args);
        if (spec.action.field === "produto") {
          delete args.produto;
          args.idProduto = record.id;
          Object.assign(args, input.values ?? {});
        }
        if (spec.action.field === "cliente") {
          args.clienteId = record.id;
          delete args.cliente;
        }
        if (spec.action.field === "conta") {
          args.contaFinanceiraId = record.id;
          args.contaFinanceira = record.nome;
        }
        if (spec.action.field === "item") {
          const item = args.itens?.[spec.action.index ?? -1];
          if (!item) failure("Item da operação inválido.");
          item.id = record.id;
          item.nome = record.nome;
        }
        validateWrite(spec.action.name, args);
        if (snapshot.task) snapshot.task.args = structuredClone(args);
      }
    }
    if (!(await this.deps.store.claim(key(request, saved.id))))
      failure("Esta seleção está sendo processada. Aguarde.", 409);
    try {
      let result: any;
      if (input.decision === "cancel")
        result = {
          reply: "Seleção cancelada. Nenhuma operação foi realizada.",
          pendingActions: [],
        };
      else if (spec.action) {
        try {
          const prepared = await this.deps.prepare(
            spec.action.name,
            args,
            request,
          );
          const preview = await this.deps.actions.propose(prepared, request);
          result = {
            reply:
              "Confira os dados da revisão. A operação só será realizada quando você confirmar.",
            pendingActions: [preview],
          };
        } catch (error) {
          if (!(error instanceof CoreIaChoiceRequired)) {
            if (error instanceof Error && error.name === "Error")
              Object.assign(error, { status: 422 });
            throw error;
          }
          result = await this.reply(error.spec, request, snapshot);
        }
      } else if (!snapshot.readOnly)
        result = await this.deps.resume(snapshot, record!, spec.kind, request);
      else
        result = {
          reply: option(spec.kind, record!).label,
          pendingActions: [],
          selectedRecord: { kind: spec.kind, id: record!.id, nome: record!.nome, nomeVariante: record!.nomeVariante, codigo: record!.codigo },
        };
      result.selectionId = saved.id;
      result.history ??= textOnlyHistory([
        ...snapshot.history,
        { role: "user", parts: [{ text: snapshot.prompt }] },
        {
          role: "model",
          parts: [
            {
              text: `Seleção encerrada: ${record?.nome ?? "cancelada"}. ${result.reply}`,
            },
          ],
        },
      ]);
      await this.deps.store.put(key(request, saved.id), {
        ...saved,
        state: "done",
        args: { ...saved.args, result },
      });
      return result;
    } catch (error) {
      await this.deps.store.put(key(request, saved.id), {
        ...saved,
        state: "pending",
      });
      throw error;
    }
  }
  async continue(id: string, prompt: string, request: CustomData, task?: CoreIaTask) {
    const text = prompt.trim();
    if (!/^[\p{L}\p{N}\s.,/()_-]{1,180}$/u.test(text)) return;
    if (/^(?:cancele|cancelar|cancel[ae]|esque[cç]a|n[aã]o quero)$/i.test(text))
      return this.select({ choiceId: id, decision: "cancel" }, request, task);
    if (
      /\b(?:qual|quais|como|mostre|liste|vendas|relat[oó]rio|pdf|saldo|cadastrar|cadastre|repor|reponha|entrada)\b/i.test(
        text,
      )
    )
      return;
    const saved = await this.load(id, request);
    if (task && saved.args.snapshot.task?.id !== task.id) failure("Seleção de outra tarefa.", 409);
    if (saved.state !== "pending") return;
    const spec = structuredClone(saved.args.spec) as CoreIaChoiceSpec;
    if (
      spec.action?.name === "createReposicaoEstoqueProduto" &&
      /^\d+(?:[.,]\d{1,3})?\s*(?:unidades?)?$/i.test(text)
    )
      spec.action.args.quantidade = Number(
        text.replace(/\s*unidades?$/i, "").replace(",", "."),
      );
    else if (/[\p{L}]/u.test(text)) spec.query = text;
    else return;
    const result = {
      ...(await this.reply(spec, request, {
        ...saved.args.snapshot,
        ...(task ? { task } : {}),
        history: [
          ...saved.args.snapshot.history,
          { role: "user", parts: [{ text: saved.args.snapshot.prompt }] },
        ],
        prompt: text,
      })),
      selectionId: id,
    };
    if (!(await this.deps.store.claim(key(request, saved.id))))
      failure("Esta seleção está sendo processada. Aguarde.", 409);
    await this.deps.store.put(key(request, saved.id), {
      ...saved,
      state: "done",
      args: { ...saved.args, result },
    });
    return result;
  }
}
