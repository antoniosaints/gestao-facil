import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Request, Response } from "express";

// Isola banco, notificações e lançamentos: nenhum saldo real é alterado.
const queries: any[] = [];
const updates: any[] = [];
const lancamentos: any[] = [];
let conta: any;
let contas: any[] = [];
let pendentes: any[] = [];
let realizadas: any[] = [];
const contaListQueries: any[] = [];
const parcelaQueries: any[] = [];
const db: any = {
  contasFinanceiro: {
    findMany: async (args: any) => {
      contaListQueries.push(args);
      return args.take ? contas.slice(args.skip, args.skip + args.take) : contas;
    },
    count: async () => contas.length,
    findFirst: async ({ where }: any) => {
      queries.push(where);
      assert.ok(Number.isSafeInteger(where.id));
      return conta && where.id === conta.id && where.contaId === conta.contaId
        && (!where.finalidade || where.finalidade === conta.finalidade) ? conta : null;
    },
    update: async (args: any) => { updates.push(args); return conta; },
  },
  parcelaFinanceiro: { findMany: async (args: any) => {
    parcelaQueries.push(args);
    return args.where.pago ? realizadas : pendentes;
  } },
  categoriaFinanceiro: { findFirst: async () => ({ id: 8 }) },
  $transaction: async (operation: any) => operation(db),
};
const savedModules = new Map<string, NodeModule | undefined>();
function stub(path: string, exports: unknown) {
  const id = require.resolve(path);
  savedModules.set(id, require.cache[id]);
  require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
}
let ajustarSaldoContaFinanceira: typeof import("./contas")["ajustarSaldoContaFinanceira"];
let listContasFinanceiro: typeof import("./contas")["listContasFinanceiro"];
let tableContasFinanceiro: typeof import("./contas")["tableContasFinanceiro"];
before(() => {
  stub("../../utils/prisma", { prisma: db });
  stub("../../routers/web", { isAccountOverdue: async () => false });
  stub("../../hooks/financeiro/socket", { sendFinanceiroUpdated: () => {} });
  stub("../../services/financeiro/lancamentoService", {
    criarLancamentoFinanceiro: async (_tx: unknown, contaId: number, payload: unknown) => {
      lancamentos.push({ contaId, payload });
      return { id: 99 };
    },
  });
  ({ ajustarSaldoContaFinanceira, listContasFinanceiro, tableContasFinanceiro } = require("./contas"));
});
after(() => {
  for (const [id, original] of savedModules) {
    if (original) require.cache[id] = original;
    else delete require.cache[id];
  }
});
beforeEach(() => {
  queries.length = updates.length = lancamentos.length = 0;
  contaListQueries.length = parcelaQueries.length = 0;
  contas = [];
  pendentes = realizadas = [];
  conta = { id: 7, contaId: 23, finalidade: "OPERACIONAL", nome: "Banco", saldoInicial: -115.33 };
});

async function ajustar(body: Record<string, unknown>, params = {}) {
  let status = 200;
  let response: any;
  const res = {
    status(code: number) { status = code; return this; },
    json(value: unknown) { response = value; return this; },
  } as Response;
  await ajustarSaldoContaFinanceira({
    customData: { contaId: 23 }, params,
    body: { contaFinanceiraId: 7, saldoInformado: 631, ...body },
  } as unknown as Request, res);
  return { status, body: response };
}

test("ajusta saldo com lançamento usando a conta do body sem parâmetro de rota", async () => {
  const result = await ajustar({ modo: "LANCAR_FINANCEIRO" });
  assert.equal(result.status, 200);
  assert.deepEqual(queries[0], { id: 7, contaId: 23, finalidade: "OPERACIONAL" });
  assert.equal(result.body.data.diferenca, 746.33);
  assert.equal(lancamentos.length, 1);
  assert.equal(lancamentos[0].contaId, 23);
  assert.equal(lancamentos[0].payload.contasFinanceiroId, 7);
  assert.equal(lancamentos[0].payload.valorTotal, 746.33);
  assert.equal(lancamentos[0].payload.tipo, "RECEITA");
  assert.equal(updates.length, 0);
});

test("ajuste interno usa a conta do body e não gera lançamento", async () => {
  const result = await ajustar({ modo: "AJUSTE_INTERNO" }, { id: "999" });
  assert.equal(result.status, 200);
  assert.deepEqual(updates[0].where, { id: 7, contaId: 23 });
  assert.equal(updates[0].data.saldoInicial.toNumber(), 631);
  assert.equal(lancamentos.length, 0);
});

test("rejeita IDs ausentes ou inválidos antes de consultar o Prisma", async () => {
  for (const id of [undefined, null, "abc", 0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await ajustar({ contaFinanceiraId: id });
    assert.equal(result.status, 400, `ID: ${id}`);
    assert.equal(result.body.message, "Informe a conta financeira.");
  }
  assert.equal(queries.length, 0);
});

test("não permite ajustar conta de outro tenant ou de finalidade não operacional", async () => {
  for (const override of [{ contaId: 24 }, { finalidade: "CAIXINHA" }, { finalidade: "CARTAO" }]) {
    conta = { ...conta, contaId: 23, finalidade: "OPERACIONAL", ...override };
    const result = await ajustar({ modo: "AJUSTE_INTERNO" });
    assert.equal(result.status, 404);
  }
  assert.equal(updates.length, 0);
  assert.equal(lancamentos.length, 0);
});

async function listar(query: Record<string, unknown>, tabela = false) {
  let status = 200;
  let body: any;
  const res = {
    status(code: number) { status = code; return this; },
    json(value: unknown) { body = value; return this; },
  } as Response;
  await (tabela ? tableContasFinanceiro : listContasFinanceiro)({
    customData: { contaId: 23 }, query,
  } as unknown as Request, res);
  return { status, body };
}
const pendencia = (overrides: Record<string, unknown> = {}) => ({
  contaFinanceira: 1, valor: "100.10", pago: false, vencimento: new Date("2026-12-15T03:00:00Z"),
  lancamento: { tipo: "RECEITA", contasFinanceiroId: 1 }, ...overrides,
});

test("listagem calcula previsão em lote sem alterar saldo atual e respeita tenant, conta efetiva e exclusões", async () => {
  contas = [{ id: 1, saldoInicial: "1000.10", ignorarNosCalculos: true }, { id: 2, saldoInicial: "-200.20" }];
  realizadas = [{ ...pendencia({ valor: "200", pago: true }), dataPagamento: new Date("2020-01-01T03:00:00Z") }];
  pendentes = [pendencia(), pendencia({ valor: "300.35", lancamento: { tipo: "DESPESA", contasFinanceiroId: 1 } })];
  const result = await listar({ previsaoMes: "2026-12" });
  assert.equal(result.status, 200);
  assert.equal(result.body.data[0].saldoAtual, 1200.1);
  assert.equal(result.body.data[0].saldoPrevisto, 999.85);
  assert.equal(result.body.data[0].entradasPendentesMes, 100.1);
  assert.equal(result.body.data[0].saidasPendentesMes, 300.35);
  assert.equal(result.body.data[0].ignorarNosCalculos, true);
  assert.equal(result.body.data[1].saldoPrevisto, -200.2);
  assert.deepEqual(contaListQueries[0].where, { contaId: 23, finalidade: "OPERACIONAL" });
  const where = parcelaQueries.find(q => q.where.pago === false).where;
  assert.deepEqual(where.lancamento, { contaId: 23, ignorado: false });
  assert.equal(where.ignorado, false);
  assert.equal(where.vencimento.gte.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(where.vencimento.lte.toISOString(), "2027-01-01T02:59:59.999Z");
  assert.deepEqual(where.OR, [
    { contaFinanceira: { in: [1, 2] } },
    { contaFinanceira: null, lancamento: { contaId: 23, contasFinanceiroId: { in: [1, 2] } } },
  ]);
  assert.ok(where.AND.length, "preserva a exclusão de baixas legadas do cartão");
});

test("ordena a previsão antes de paginar em ambas as direções e preserva busca e saldo atual", async () => {
  contas = [
    { id: 1, saldoInicial: 100 }, { id: 2, saldoInicial: 200 }, { id: 3, saldoInicial: 300 },
  ];
  pendentes = [pendencia({ valor: 500 })];
  for (const [order, ids] of [["asc", [2, 3, 1]], ["desc", [1, 3, 2]]] as const) {
    for (let page = 1; page <= 3; page++) {
      const result = await listar({ previsaoMes: "2026-12", sortBy: "saldoPrevisto", order, page: String(page), pageSize: "1", search: "Banco" }, true);
      assert.equal(result.body.data[0].id, ids[page - 1]);
      assert.equal(result.body.totalPages, 3);
      assert.equal(contaListQueries.at(-1).take, undefined);
      assert.equal(contaListQueries.at(-1).where.OR[0].nome.contains, "Banco");
    }
  }
});

test("mantém contrato e custo da listagem sem mês e retorna lista vazia sem consultar parcelas", async () => {
  contas = [{ id: 1, saldoInicial: 100 }];
  const result = await listar({});
  assert.equal(result.body.data[0].saldoPrevisto, undefined);
  assert.equal(parcelaQueries.length, 1);
  assert.equal(parcelaQueries[0].where.pago, true);
  contas = [];
  parcelaQueries.length = 0;
  assert.deepEqual((await listar({ previsaoMes: "2026-12" })).body.data, []);
  assert.equal(parcelaQueries.length, 0);
});

test("rejeita mês malformado antes de ler contas ou parcelas nos dois endpoints", async () => {
  for (const tabela of [false, true]) {
    for (const previsaoMes of ["2026-13", ["2026-12"], "2026-12-01"]) {
      assert.equal((await listar({ previsaoMes }, tabela)).status, 400);
    }
  }
  assert.equal(contaListQueries.length, 0);
  assert.equal(parcelaQueries.length, 0);
});
