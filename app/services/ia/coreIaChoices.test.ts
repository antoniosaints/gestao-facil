import test from "node:test";
import assert from "node:assert/strict";
import { CoreIaChoices } from "./coreIaChoices";
import {
  CoreIaActions,
  type ActionStore,
  type StoredAction,
} from "./coreIaActions";
import { prepareCoreIaAction } from "./coreIaPrepareAction";
import { CoreIaChoiceRequired, coreIaReadChoice } from "./coreIaChoiceSpec";
import { coreIaChoiceForPrompt } from "./coreIaChoiceRouting";
import { resolveCoreIaContext } from "./coreIaIntent";
import { normalizeSearchText } from "../../helpers/searchText";
import { runCoreIaAgent } from "./coreIaAgent";
import { coreIaChatSchema } from "./coreIaProtocol";
import type { CustomData } from "../../helpers/getCustomRequest";
const user = { contaId: 7, userId: 1 } as CustomData;
const snapshot = {
  prompt: "Reponha 10 unidades do SSD",
  history: [],
  readOnly: false,
  writeTool: "createReposicaoEstoqueProduto" as const,
};
class MemoryStore implements ActionStore {
  values = new Map<string, StoredAction>();
  async put(k: string, v: StoredAction) {
    this.values.set(k, structuredClone(v));
  }
  async get(k: string) {
    return structuredClone(this.values.get(k) ?? null);
  }
  async claim(k: string) {
    const v = this.values.get(k);
    if (v?.state !== "pending") return false;
    v.state = "executing";
    return true;
  }
}
const product = (id: number, nome: string, extra: any = {}) => ({
  id,
  contaId: 7,
  nome,
  Uid: `PRO_${id}`,
  codigo: `SSD-${id}`,
  nomeVariante: "Padrão",
  preco: 245.9,
  estoque: 0,
  minimo: 0,
  saidas: true,
  status: "ATIVO",
  ProdutoBase: null,
  ...extra,
});
function fixture(
  products = [
    product(1, "ssd de 240 gb"),
    product(2, "SSD 480GB"),
    product(3, "ssd de 240 gb", { contaId: 8 }),
  ],
  security: { authorizeTool?: (request: CustomData, name: string, args?: unknown) => Promise<void>; accessFingerprint?: (request: CustomData) => Promise<string> } = {},
) {
  const store = new MemoryStore(),
    queries: any[] = [],
    executed: any[] = [],
    resumed: any[] = [];
  function match(r: any, where: any): boolean {
    return Object.entries(where).every(([k, v]: any) =>
      k === "OR"
        ? v.some((w: any) => match(r, w))
        : k === "AND"
          ? v.every((w: any) => match(r, w))
          : k === "ProdutoBase"
            ? !!r.ProdutoBase && match(r.ProdutoBase, v)
            : v && typeof v === "object" && "contains" in v
              ? r[k] != null &&
                normalizeSearchText(r[k]).includes(
                  normalizeSearchText(v.contains),
                )
              : r[k] === v,
    );
  }
  const table = (rows: any[]) => ({
    findMany: async (q: any) => {
      queries.push(q);
      return rows
        .filter((r) => match(r, q.where))
        .sort((a, b) => a.nome.localeCompare(b.nome) || a.id - b.id)
        .slice(q.skip ?? 0, (q.skip ?? 0) + q.take);
    },
    findFirst: async (q: any) => {
      queries.push(q);
      return rows.find((r) => match(r, q.where)) ?? null;
    },
  });
  const db = {
    produto: table(products),
    clientesFornecedores: table([
      { id: 11, contaId: 7, nome: "Maria", Uid: "CLI_A" },
      { id: 12, contaId: 8, nome: "Maria", Uid: "CLI_B" },
    ]),
    servicos: table([{ id: 21, contaId: 7, nome: "Instalação", preco: 80 }]),
    contasFinanceiro: table([
      { id: 31, contaId: 7, nome: "Nubank", finalidade: "OPERACIONAL" },
      { id: 32, contaId: 7, nome: "Reserva", finalidade: "CAIXINHA" },
      { id: 33, contaId: 8, nome: "Outra", finalidade: "OPERACIONAL" },
    ]),
  };
  const actions = new CoreIaActions(store, async (...args) => {
    executed.push(args);
    return { response: {} };
  });
  let authorized = true;
  const service = new CoreIaChoices({
    db,
    store,
    actions,
    authorize: async () => authorized,
    ...security,
    prepare: (name, args, request) =>
      prepareCoreIaAction(name, args, request, db, async () => ({
        conta: { id: 31, nome: "Nubank" },
      })),
    resume: async (...args) => {
      resumed.push(args);
      return { reply: "Continuação", pendingActions: [] };
    },
  });
  return {
    service,
    store,
    db,
    queries,
    executed,
    resumed,
    actions,
    deny() {
      authorized = false;
    },
  };
}
const restockSpec = (quantidade?: number) => ({
  kind: "produto" as const,
  query: "ssd",
  action: {
    name: "createReposicaoEstoqueProduto" as const,
    field: "produto" as const,
    args: quantidade === undefined ? {} : { quantidade },
  },
});

test("access revoked after selection creation blocks lookup, selection and continuation before querying records", async () => {
  let blocked = false;
  const f = fixture(undefined, { authorizeTool: async (_req, name) => {
    if (blocked && name === "createReposicaoEstoqueProduto") throw Object.assign(new Error("Acesso revogado"), { status: 403 });
  } });
  const choice = await f.service.create(restockSpec(4), user, snapshot);
  const count = f.queries.length;
  blocked = true;
  for (const run of [
    () => f.service.lookup({ choiceId: choice.id, search: "ssd", page: 1 }, user),
    () => f.service.select({ choiceId: choice.id, decision: "select", recordId: 1 }, user),
    () => f.service.continue(choice.id, "SSD", user),
  ]) await assert.rejects(run(), (error: any) => error.status === 403);
  assert.equal(f.queries.length, count);
  assert.equal(f.executed.length, 0);
});
test("a saved lookup cannot replay private model history after access settings change", async () => {
  let revision = "a";
  const f = fixture(undefined, { accessFingerprint: async () => revision, authorizeTool: async () => {} });
  const choice = await f.service.create({ kind: "cliente", query: "Maria" }, user, {
    prompt: "Registre uma venda", readOnly: false, writeTool: "createVendaNova",
    history: [{ role: "user", parts: [{ text: "Financeiro" }] }, { role: "model", parts: [{ text: "PRIVATE FINANCIAL TOTAL" }] }],
  });
  revision = "b";
  await f.service.select({ choiceId: choice.id, decision: "select", recordId: 11 }, user);
  assert.equal(f.resumed.length, 1);
  assert.deepEqual(f.resumed[0][0].history, []);
});
test("sale product selection uses a sale-scoped lookup without granting catalog management", async () => {
  const checked: string[] = [];
  const f = fixture(undefined, { authorizeTool: async (_req, name) => {
    checked.push(name);
    assert.notEqual(name, "getProdutosSistema");
  } });
  const choice = await f.service.create({ kind: "produto", query: "ssd" }, user, { prompt: "Registre uma venda de SSD", history: [], readOnly: false, writeTool: "createVendaNova" });
  const result = await f.service.lookup({ choiceId: choice.id, search: "ssd", page: 1 }, user);
  assert.ok(result.results.length);
  assert.ok(checked.includes("selecionarProdutoVenda"));
  assert.ok(checked.includes("createVendaNova"));
  assert.equal(f.executed.length, 0);
});

test("ssd retorna produtos reais e estoque zero; escolher só prepara revisão e mantém quantidade", async () => {
  const f = fixture();
  const c = await f.service.create(restockSpec(10), user, snapshot);
  const options = await f.service.lookup(
    { choiceId: c.id, search: "ssd", page: 1 },
    user,
  );
  assert.deepEqual(new Set(options.results.map((r) => r.id)), new Set([1, 2]));
  assert.ok(options.results.some((r) => /240 gb.*Estoque: 0/.test(r.label)));
  assert.equal(c.fields[0].value, 10);
  const r = await f.service.select(
    { choiceId: c.id, decision: "select", recordId: 1 },
    user,
  );
  assert.equal(r.pendingActions.length, 1);
  assert.equal(r.pendingActions[0].title, "Repor estoque");
  assert.ok(
    r.pendingActions[0].fields.some(
      (x: any) => x.label === "Quantidade" && x.value === "10",
    ),
  );
  assert.equal(f.executed.length, 0);
  const repeated = await f.service.select(
    { choiceId: c.id, decision: "select", recordId: 1 },
    user,
  );
  assert.equal(repeated.pendingActions[0].id, r.pendingActions[0].id);
  await f.actions.decide(r.pendingActions[0].id, "confirm", user);
  assert.equal(f.executed.length, 1);
  assert.equal(f.executed[0][1].idProduto, 1);
});

test("SelectAjax pagina ssd sem limitar a primeira amostra nem repetir registros", async () => {
  const f = fixture(
    Array.from({ length: 225 }, (_, i) =>
      product(i + 1, `SSD ${String(i).padStart(3, "0")}`),
    ),
  );
  const c = await f.service.create({ kind: "produto", query: "ssd" }, user, {
    ...snapshot,
    readOnly: true,
  });
  const ids: number[] = [];
  for (let page = 1; page <= 12; page++) {
    const r = await f.service.lookup(
      { choiceId: c.id, search: "ssd", page },
      user,
    );
    ids.push(...r.results.map((r) => r.id));
    assert.equal(r.hasMore, page < 12);
  }
  assert.equal(ids.length, 225);
  assert.equal(new Set(ids).size, 225);
});

test("busca por capacidade continua reconhecendo espaços, acentos e códigos", async () => {
  const f = fixture(),
    c = await f.service.create(restockSpec(10), user, snapshot);
  for (const search of ["ssd240gb", "SSD de 240 GB", "SSD-1"]) {
    const r = await f.service.lookup({ choiceId: c.id, search, page: 1 }, user);
    assert.deepEqual(
      r.results.map((r) => r.id),
      [1],
    );
  }
});

test("escolhas são isoladas por conta, usuário, permissão e prazo", async () => {
  const f = fixture(),
    c = await f.service.create(restockSpec(10), user, snapshot);
  for (const other of [
    { ...user, contaId: 8 },
    { ...user, userId: 2 },
  ])
    await assert.rejects(
      f.service.lookup({ choiceId: c.id, search: "", page: 1 }, other),
      /expirou/,
    );
  await assert.rejects(
    f.service.select({ choiceId: c.id, decision: "select", recordId: 3 }, user),
    /não está disponível/,
  );
  f.deny();
  await assert.rejects(
    f.service.lookup({ choiceId: c.id, search: "ssd", page: 1 }, user),
    /permissão/,
  );
  const g = fixture(),
    expired = await g.service.create(restockSpec(10), user, snapshot);
  const stored = [...g.store.values.values()][0];
  stored.expiresAt = new Date(0).toISOString();
  await assert.rejects(
    g.service.select(
      { choiceId: expired.id, decision: "select", recordId: 1 },
      user,
    ),
    /expirou/,
  );
});

test("quantidade obrigatória é validada; custo e nota são opcionais e não vêm do preço de venda", async () => {
  const f = fixture(),
    c = await f.service.create(restockSpec(), user, snapshot);
  await assert.rejects(
    f.service.select({ choiceId: c.id, decision: "select", recordId: 1 }, user),
  );
  await assert.rejects(
    f.service.select(
      {
        choiceId: c.id,
        decision: "select",
        recordId: 1,
        values: { quantidade: 0 },
      },
      user,
    ),
  );
  const r = await f.service.select(
    {
      choiceId: c.id,
      decision: "select",
      recordId: 1,
      values: { quantidade: 10.5, valor: 150, nota: "NF1" },
    },
    user,
  );
  assert.ok(r.pendingActions[0].fields.some((x: any) => x.value === "10.5"));
  assert.ok(!JSON.stringify(r.pendingActions[0].fields).includes("245,90"));
});

test("contas excluem cartões/caixinhas; clientes e serviços usam o mesmo contrato", async () => {
  const f = fixture();
  for (const [kind, id] of [
    ["cliente", 11],
    ["servico", 21],
    ["conta", 31],
  ] as const) {
    const c = await f.service.create({ kind }, user, {
      ...snapshot,
      readOnly: true,
    });
    const list = await f.service.lookup(
      { choiceId: c.id, search: "", page: 1 },
      user,
    );
    assert.deepEqual(
      list.results.map((r) => r.id),
      [id],
    );
    const r = await f.service.select(
      { choiceId: c.id, decision: "select", recordId: id },
      user,
    );
    assert.equal(r.pendingActions.length, 0);
  }
  assert.equal(f.executed.length, 0);
});

test("texto complementa a busca e a quantidade sem perder os dados; cancelamento encerra", async () => {
  const f = fixture(),
    c = await f.service.create(restockSpec(10), user, snapshot);
  const narrowed = await f.service.continue(c.id, "ssd240gb", user);
  assert.equal(narrowed!.selections[0].query, "ssd240gb");
  assert.equal(narrowed!.selections[0].fields[0].value, 10);
  const qty = await f.service.continue(narrowed!.selections[0].id, "12", user);
  assert.equal(qty!.selections[0].fields[0].value, 12);
  assert.equal(qty!.selections[0].query, "ssd240gb");
  assert.equal(
    await f.service.continue(qty!.selections[0].id, "Quais as vendas?", user),
    undefined,
  );
  const canceled = await f.service.select(
    { choiceId: qty!.selections[0].id, decision: "cancel" },
    user,
  );
  assert.match(canceled.reply, /cancelada/);
  assert.equal(f.executed.length, 0);
});

test("vendas preservam item/quantidade ao selecionar uma variante ambígua", async () => {
  const f = fixture([
    product(1, "SSD", { estoque: 20, nomeVariante: "Azul" }),
    product(2, "SSD", { estoque: 20, nomeVariante: "Preto" }),
  ]);
  let spec: any;
  try {
    await prepareCoreIaAction(
      "createVendaNova",
      { itens: [{ nome: "SSD", tipo: "PRODUTO", quantidade: 2 }] },
      user,
      f.db,
      async () => ({}),
    );
  } catch (e) {
    assert.ok(e instanceof CoreIaChoiceRequired);
    spec = e.spec;
  }
  assert.equal(spec.action.index, 0);
  const c = await f.service.create(spec, user, {
    ...snapshot,
    writeTool: "createVendaNova",
  });
  const r = await f.service.select(
    { choiceId: c.id, decision: "select", recordId: 2 },
    user,
  );
  assert.equal(r.pendingActions[0].title, "Registrar venda");
  const stored = [...f.store.values.values()].find(
    (v) => v.name === "createVendaNova",
  )!;
  assert.equal(stored.args.itens[0].id, 2);
  assert.equal(stored.args.itens[0].quantidade, 2);
  assert.equal(f.executed.length, 0);
});

test("buscas do agente entregam o seletor sem uma rodada capaz de inventar ausência", async () => {
  const f = fixture();
  let rounds = 0;
  const r = await runCoreIaAgent("ssd", user, {
    chat: {
      sendMessage: async () => {
        rounds++;
        return {
          response: {
            functionCalls: () => [
              { name: "getProdutosSistema", args: { product: "ssd" } },
            ],
            text: () => "Não existe",
          },
        };
      },
      getHistory: async () => [],
    },
    actions: f.actions,
    authorize: async () => true,
    prepare: async () => {
      throw Error("não deve preparar");
    },
    read: async () => ({ produtos: [] }),
    knownTools: new Set(["getProdutosSistema"]),
    readOnly: true,
    choose: (spec) =>
      f.service.reply(spec, user, {
        ...snapshot,
        prompt: "ssd",
        readOnly: true,
      }),
  });
  assert.equal(rounds, 1);
  assert.equal(r.selections.length, 1);
  assert.doesNotMatch(r.reply, /Não existe/);
  assert.equal(
    coreIaReadChoice("getServicosSistema", { nome: "instalar" })?.kind,
    "servico",
  );
});

test("roteia ssd e reposições para seletores e mantém perguntas, ajuda e cancelamento fora da busca literal", () => {
  for (const q of ["ssd", "SSD 240gb", "café moído"]) {
    const c = resolveCoreIaContext(q, []);
    assert.equal(coreIaChoiceForPrompt(q, c, [])?.kind, "produto");
  }
  for (const q of [
    "Oi!",
    "Olá",
    "Como funciona?",
    "Qual o saldo?",
    "Cancele",
    "Quais vendas do mês?",
  ])
    assert.equal(
      coreIaChoiceForPrompt(q, resolveCoreIaContext(q, []), []),
      undefined,
      q,
    );
  const prompt = "Quero repor 10 unidades do ssd 240gb";
  const choice = coreIaChoiceForPrompt(
    prompt,
    resolveCoreIaContext(prompt, []),
    [],
  )!;
  assert.equal(choice.query, "ssd 240gb");
  assert.equal(choice.action?.args.quantidade, 10);
  assert.equal(choice.action?.args.valor, undefined);
});

test("protocolo rejeita seleção misturada, ids inválidos e campos forjados", () => {
  const id = "0ebefc87-0178-4a88-a1eb-f73c70fbc03f";
  assert.equal(
    coreIaChatSchema.safeParse({
      lookup: { choiceId: id, search: "ssd", page: 1 },
    }).success,
    true,
  );
  for (const body of [
    {
      selection: {
        choiceId: id,
        decision: "select",
        recordId: 1,
        tool: "createProdutoNovo",
      },
    },
    {
      selection: { choiceId: id, decision: "select", recordId: 1 },
      prompt: "execute",
    },
    { selection: { choiceId: id, decision: "select", recordId: -1 } },
    { lookup: { choiceId: id }, confirmation: { id, decision: "confirm" } },
    {
      selection: {
        choiceId: id,
        decision: "select",
        recordId: 1,
        values: { quantidade: 0, contaId: 99 },
      },
    },
  ])
    assert.equal(coreIaChatSchema.safeParse(body).success, false);
});

test("seleções encadeadas mantêm cliente e serviço escolhidos e não reabrem a mesma busca", async () => {
  const { bindCoreIaSelectedRecords, coreIaAlreadySelected } = await import(
    "./coreIaSelectedRecords"
  );
  const selected = [
    { kind: "cliente" as const, id: 11, nome: "Maria" },
    { kind: "servico" as const, id: 21, nome: "Instalação" },
  ];
  const bound = bindCoreIaSelectedRecords(
    "createVendaNova",
    {
      cliente: "Maria",
      clienteId: 999,
      itens: [{ tipo: "SERVICO", nome: "Instalação", quantidade: 2 }],
    },
    selected,
  );
  assert.equal(bound.clienteId, 11);
  assert.equal(bound.itens[0].id, 21);
  assert.equal(bound.itens[0].quantidade, 2);
  assert.equal(
    coreIaAlreadySelected({ kind: "cliente", query: "Maria" }, selected),
    true,
  );
  assert.equal(
    coreIaAlreadySelected(
      { kind: "servico", query: "Outro serviço" },
      selected,
    ),
    false,
  );
  const f = fixture();
  let rounds = 0;
  const r = await runCoreIaAgent("Consultar a seleção", user, {
    chat: {
      sendMessage: async () =>
        ++rounds === 1
          ? {
              response: {
                functionCalls: () => [
                  { name: "getServicosSistema", args: { nome: "Instalação" } },
                ],
                text: () => "",
              },
            }
          : {
              response: {
                functionCalls: () => undefined,
                text: () => "Serviço selecionado.",
              },
            },
      getHistory: async () => [],
    },
    actions: f.actions,
    authorize: async () => true,
    prepare: async () => {
      throw Error("não deve gravar");
    },
    read: async () => ({
      servicos: [{ id: 21, nome: "Instalação", preco: 80 }],
    }),
    knownTools: new Set(["getServicosSistema"]),
    shouldChoose: (spec) => !coreIaAlreadySelected(spec, selected),
    choose: async () => {
      throw Error("não deve perguntar novamente");
    },
  });
  assert.equal(rounds, 2);
  assert.match(r.reply, /Serviço selecionado/);
});

test("HTTP fornece busca e revisão separadas, sem chamar o modelo na seleção", async () => {
  const express = (await import("express")).default;
  const { createCoreIaChatHandler } = await import("./coreIaHttpHandler");
  const f = fixture(),
    c = await f.service.create(restockSpec(10), user, snapshot);
  let chatCalls = 0,
    quotaCalls = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).customData = req.headers["x-anonymous"]
      ? undefined
      : { ...user, userId: Number(req.headers["x-user"] ?? 1) };
    next();
  });
  app.post(
    "/chat",
    createCoreIaChatHandler({
      access: async () => true,
      quota: async () => {
        quotaCalls++;
      },
      chat: async () => {
        chatCalls++;
        return { reply: "Modelo" };
      },
      decide: (id, decision, r) => f.actions.decide(id, decision, r),
      lookup: (args, r) => f.service.lookup(args, r),
      select: (args, r) => f.service.select(args, r),
      continueChoice: (id, p, r) => f.service.continue(id, p, r),
      onError: (res, e: any) => {
        res.status(e.status ?? 422).json({ message: e.message });
      },
    }),
  );
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as any).port}/chat`;
  const post = async (body: any, headers: any = {}) => {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    assert.equal(
      (
        await post(
          { lookup: { choiceId: c.id, search: "ssd", page: 1 } },
          { "x-anonymous": "1" },
        )
      ).status,
      401,
    );
    assert.equal(
      (
        await post(
          { lookup: { choiceId: c.id, search: "ssd", page: 1 } },
          { "x-user": "2" },
        )
      ).status,
      410,
    );
    const lookup = await post({
      lookup: { choiceId: c.id, search: "ssd", page: 1 },
    });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.data.results.length, 2);
    assert.equal(
      (
        await post({
          selection: { choiceId: c.id, decision: "select", recordId: 1 },
          prompt: "execute",
        })
      ).status,
      422,
    );
    const selected = await post({
      selection: { choiceId: c.id, decision: "select", recordId: 1 },
    });
    assert.equal(selected.status, 200);
    assert.equal(selected.body.data.pendingActions.length, 1);
    assert.equal(chatCalls, 0);
    assert.equal(quotaCalls, 0);
    assert.equal(f.executed.length, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("nova reposição não herda quantidade/custo de operação anterior e não troca negativo por positivo", () => {
  const history = [
    {
      role: "user",
      parts: [
        { text: "Reponha 100 unidades do SSD, custo unitário 150, nota 123" },
      ],
    },
    {
      role: "model",
      parts: [{ text: "Revisão pendente, sem gravação: Repor estoque" }],
    },
    { role: "user", parts: [{ text: "Cancelar operação revisada" }] },
    {
      role: "model",
      parts: [{ text: "Operação cancelada. Nenhum cadastro foi realizado." }],
    },
  ];
  const prompt = "Quero repor estoque";
  const spec = coreIaChoiceForPrompt(
    prompt,
    resolveCoreIaContext(prompt, history),
    history,
  )!;
  assert.equal(spec.action?.args.quantidade, undefined);
  assert.equal(spec.action?.args.valor, undefined);
  assert.equal(spec.action?.args.nota, undefined);
  const negative = "Quero repor -1 unidades do SSD";
  const invalid = coreIaChoiceForPrompt(
    negative,
    resolveCoreIaContext(negative, []),
    [],
  )!;
  assert.equal(invalid.action?.args.quantidade, -1);
  for (const greeting of ["Tudo bem", "Beleza", "E aí", "Valeu"])
    assert.equal(
      coreIaChoiceForPrompt(greeting, resolveCoreIaContext(greeting, []), []),
      undefined,
      greeting,
    );
});
