import { randomUUID } from "node:crypto";
import type { Content } from "@google/generative-ai";
import { writeSchemas, type WriteToolName } from "./coreIaToolPolicy";
import {
  coreIaCapability,
  coreIaDomains,
  type CoreIaDomain,
} from "./coreIaCapabilities";
import type { CoreIaChoice, CoreIaSelectedRecord } from "./coreIaChoiceSpec";
import type { ActionPreview } from "./coreIaActions";
import { resolveCoreIaContext, identifyCoreIaIntent } from "./coreIaIntent";
import { coreIaAgentFor } from "./coreIaAgents";
import { coreIaFinancialInput } from "./coreIaFinancialInput";

export type CoreIaTask = {
  id: string;
  domain: CoreIaDomain;
  tool: WriteToolName;
  status:
    | "collecting"
    | "selection"
    | "review"
    | "done"
    | "cancelled"
    | "expired";
  args: Record<string, any>;
  selected: CoreIaSelectedRecord[];
  awaiting: string[];
  history: Content[];
  prompt: string;
  updatedAt: string;
  choice?: CoreIaChoice;
  review?: ActionPreview;
  selectionIds?: string[];
};
export type CoreIaConversation = {
  id: string;
  history: Content[];
  tasks: CoreIaTask[];
  activeTaskId?: string;
  lookups?: CoreIaChoice[];
  selectedRecords?: CoreIaSelectedRecord[];
  operationQuestion?: { prompt: string; taskId?: string };
  accessFingerprint?: string;
};
export type CoreIaRuntimeContext = {
  task?: CoreIaTask;
  domain?: CoreIaDomain;
  records?: CoreIaSelectedRecord[];
  writeTool?: WriteToolName;
  intent?: ReturnType<typeof resolveCoreIaContext>;
};
export const coreIaTaskOpen = (task: CoreIaTask) =>
  ["collecting", "selection", "review"].includes(task.status);
const normalize = (v: string) =>
  v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
export function newCoreIaTask(tool: WriteToolName, prompt: string): CoreIaTask {
  return {
    id: randomUUID(),
    domain: coreIaCapability(tool)!.domain,
    tool,
    status: "collecting",
    args: {},
    selected: [],
    awaiting: [],
    history: [],
    prompt,
    updatedAt: new Date().toISOString(),
  };
}
// Existing tasks already ingest user input in the conversation orchestrator.
// Resume/selection prompts are server instructions, never field answers.
export function initializeCoreIaRuntimeTask(
  runtime: CoreIaRuntimeContext | undefined,
  tool: WriteToolName | undefined,
  prompt: string,
) {
  if (!runtime || runtime.task || !tool) return;
  const task = newCoreIaTask(tool, prompt);
  task.selected = runtime.records ?? [];
  coreIaTaskInput(task, prompt);
  runtime.task = task;
  runtime.records = task.selected;
}
// Valida cada campo conhecido, sem aplicar defaults nos campos ainda ausentes.
export function coreIaDraftFields(tool: WriteToolName, raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const schema: any = writeSchemas[tool];
  const shape = (schema.shape ? schema : schema.innerType()).shape;
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || !shape[key]) continue;
    const parsed = shape[key].safeParse(value);
    if (parsed.success) result[key] = parsed.data;
  }
  return result;
}
export function rememberCoreIaDraft(
  task: CoreIaTask | undefined,
  tool: WriteToolName,
  raw: unknown,
) {
  const fields = coreIaDraftFields(tool, raw);
  if (!task || task.tool !== tool) return fields;
  // Dados coletados/selecionados prevalecem sobre reinterpretações posteriores.
  task.args = { ...fields, ...task.args };
  task.updatedAt = new Date().toISOString();
  return task.args;
}
const fieldPatterns: Record<string, RegExp> = {
  nome: /\bnome\b/,
  servico: /\b(nome|servico)\b/,
  preco: /\b(preco|valor de venda)\b/,
  descricao: /\bdescricao\b/,
  valor: /\bvalor\b/,
  tipo: /\btipo\b/,
  categoria: /\bcategoria\b/,
  contaFinanceira: /\bconta\b/,
  formaPagamento: /\bforma de pagamento\b/,
  data: /\b(data|vencimento)\b/,
  quantidade: /\bquantidade\b/,
  produto: /\b(produto|variante|codigo)\b/,
  cliente: /\bcliente\b/,
  itens: /\b(itens|produto ou servico)\b/,
};
export function coreIaAwaitedFields(tool: WriteToolName, reply: string) {
  const text = normalize(reply.match(/informe:\s*(.*?)\./i)?.[1] ?? reply);
  const schema: any = writeSchemas[tool];
  const shape = (schema.shape ? schema : schema.innerType()).shape;
  return Object.entries(fieldPatterns)
    .filter(([field, regex]) => shape[field] && regex.test(text))
    .map(([field]) => field);
}
export function coreIaTaskInput(task: CoreIaTask, prompt: string) {
  const text = normalize(prompt);
  if (task.tool === "createLancamentoFinanceiro" &&
    !(task.awaiting.length === 1 && !["valor", "tipo", "contaFinanceira"].includes(task.awaiting[0])))
    Object.assign(task.args, coreIaDraftFields(task.tool, coreIaFinancialInput(prompt)));
  const decimal = (value: string, money = false) =>
    Number(
      value.includes(",")
        ? value.replace(/\./g, "").replace(",", ".")
        : money && /^\d{1,3}(?:\.\d{3})+$/.test(value)
          ? value.replace(/\./g, "")
          : value,
    );
  if (["createProdutoNovo", "createServicoNovo"].includes(task.tool)) {
    const named = prompt.match(
      /\b(?:chamad[oa]|nome\s*[:=])\s+(.+?)(?=\.(?:\s|$)|[;\n]|,\s*(?:pre[cç]o|valor|estoque)|\s+(?:por\s+(?:R\$|\d)|R\$|(?:pre[cç]o|valor)\s*[:=]?\s*(?:R\$|\d))|$)/i,
    );
    if (named)
      Object.assign(
        task.args,
        coreIaDraftFields(task.tool, {
          [task.tool === "createServicoNovo" ? "servico" : "nome"]:
            named[1].trim(),
        }),
      );
    const amount =
      prompt.match(
        /\b(?:pre[cç]o(?: de venda)?|valor(?: de venda)?|por|custa)\s*(?:de|:|=)?\s*(?:R\$\s*)?(\d+(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:\.\d{1,2})?)(?!\d|[.,]\d|\s*(?:gb|tb|mm|kg)\b)/i,
      ) ??
      prompt.match(
        /R\$\s*(\d+(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:\.\d{1,2})?)(?!\d|[.,]\d)/i,
      ) ??
      prompt.match(/\b(\d+(?:[.,]\d{1,2})?)\s*reais\b/i);
    if (amount)
      Object.assign(
        task.args,
        coreIaDraftFields(task.tool, {
          preco: decimal(amount[1], true),
        }),
      );
  }
  const key = task.awaiting.length === 1 ? task.awaiting[0] : undefined;
  if (!key || text.length > 180) return;
  let value: any = prompt
    .replace(
      new RegExp(
        `^${key === "categoria" ? "categoria" : key}\\s*[:=]\\s*`,
        "i",
      ),
      "",
    )
    .trim();
  if (["quantidade", "valor", "preco"].includes(key)) {
    const match = value
      .replace(/[.;]$/, "")
      .match(
        /^(?:R\$\s*)?(\d+(?:\.\d{3})*(?:,\d{1,3})?|\d+(?:\.\d{1,3})?)\s*(?:unidades?|reais)?$/i,
      );
    if (!match) return;
    value = decimal(match[1], key !== "quantidade");
  }
  const patch = coreIaDraftFields(task.tool, { [key]: value });
  Object.assign(task.args, patch);
}
export function coreIaMissingPrice(task: CoreIaTask) {
  if (
    ["createProdutoNovo", "createServicoNovo"].includes(task.tool) &&
    task.args.preco === undefined
  )
    return {
      reply: `Para preparar a revisão, informe: ${task.tool === "createProdutoNovo" ? "preço de venda" : "preço"}. Nada será gravado antes de você conferir os dados e clicar em Confirmar.`,
      pendingActions: [],
    };
}
export type CoreIaTaskRouting = {
  context: ReturnType<typeof resolveCoreIaContext>;
  task?: CoreIaTask;
  resume?: CoreIaTask;
  cancel?: CoreIaTask;
  ambiguousResume?: boolean;
  domain?: CoreIaDomain;
};
export function coreIaTaskRoute(prompt: string, state: CoreIaConversation): CoreIaTaskRouting {
  const context = resolveCoreIaContext(prompt, state.history);
  const original = identifyCoreIaIntent(prompt);
  const text = normalize(prompt);
  const resume =
    /\b(retom|voltando|continuar (?:a|o|com)|continue (?:a|o|com))/.test(text);
  if (resume) {
    const domain = /reposi|estoque|produto/.test(text)
      ? "produtos"
      : /financeir|lancamento|receita|despesa/.test(text)
        ? "financeiro"
        : /venda/.test(text)
          ? "vendas"
          : /cliente/.test(text)
            ? "clientes"
            : /servico|\bos\b/.test(text)
              ? "servicos"
              : undefined;
    const candidates = state.tasks.filter(
      (t) => coreIaTaskOpen(t) && (!domain || t.domain === domain),
    );
    return {
      context,
      resume: candidates.length === 1 ? candidates[0] : undefined,
      ambiguousResume: candidates.length !== 1,
    };
  }
  const active = state.tasks.find(
    (t) => t.id === state.activeTaskId && coreIaTaskOpen(t),
  );
  // An explicit financial answer must not be swallowed by a pending sale.
  if (original.mode === "cadastro" && original.entity === "lançamento financeiro" &&
    /\b(receitas?|despesas?|entradas?|saidas?)\b/.test(text) &&
    /(?:r\$\s*\d|\d[\d.,]*\s*rea(?:l|is)\b)/.test(text) &&
    !/\b(lance|lanca|lancar|registre|registrar|registra|crie|criar|nova?)\b/.test(text))
    return { context: resolveCoreIaContext(prompt, []), task: active?.domain === "financeiro" ? active : undefined };
  const explicitQuery =
    context.mode !== "cadastro" &&
    (/\?|\b(mostre|liste|consulte|busque|pesquise|qual|quais|como|onde|quando|resumo|saldo|pdf|relatorio|pendencias|estoque atual)\b/.test(
      text,
    ) ||
      ["análise", "relatório", "autoajuda"].includes(context.mode));
  const cancel =
    /^(?:cancele|cancelar|esqueca|nao quero)(?: (?:isso|a operacao|a tarefa))?[.!]*$/.test(
      text,
    );
  if (cancel && active) return { context, cancel: active };
  if (
    active &&
    original.mode !== "cadastro" &&
    !explicitQuery &&
    !/^(?:oi|ola|obrigad[oa]|sim|ok|confirmo|confirmar|nao)[.!]*$/.test(text)
  ) {
    const domainEntity = (
      {
        financeiro: "lançamento financeiro",
        vendas: "venda",
        produtos: "produto",
        clientes: "cliente",
        servicos: "serviço",
      } as Record<string, string>
    )[active.domain];
    return {
      context: {
        ...context,
        mode: "cadastro",
        entity: domainEntity,
        writeTool: active.tool,
        continuingWrite: true,
      },
      task: active,
    };
  }
  // Consultas novas não herdam uma escrita de um histórico textual antigo.
  if (context.continuingWrite)
    return { context: resolveCoreIaContext(prompt, []) };
  return { context, domain: coreIaAgentFor(context) };
}
export function coreIaPublicTasks(state: CoreIaConversation) {
  return state.tasks.filter(coreIaTaskOpen).map((task) => ({
    id: task.id,
    domain: task.domain,
    title: coreIaCapability(task.tool)!.title,
    agent: coreIaDomains[task.domain],
    status: task.status,
    active: task.id === state.activeTaskId,
    summary:
      task.args.descricao ??
      task.args.nome ??
      task.args.servico ??
      task.args.produto ??
      task.selected.map((s) => s.nome).join(", "),
    choiceId: task.choice?.id,
    reviewId: task.review?.id,
  }));
}
