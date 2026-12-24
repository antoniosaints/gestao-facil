import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Request, Response } from "express";

// Isola banco, notificações e lançamentos: nenhum saldo real é alterado.
const queries: any[] = [];
const updates: any[] = [];
const lancamentos: any[] = [];
let conta: any;
const db: any = {
  contasFinanceiro: {
    findFirst: async ({ where }: any) => {
      queries.push(where);
      assert.ok(Number.isSafeInteger(where.id));
      return conta && where.id === conta.id && where.contaId === conta.contaId
        && (!where.finalidade || where.finalidade === conta.finalidade) ? conta : null;
    },
    update: async (args: any) => { updates.push(args); return conta; },
  },
  parcelaFinanceiro: { findMany: async () => [] },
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
before(() => {
  stub("../../utils/prisma", { prisma: db });
  stub("../../routers/web", {});
  stub("../../hooks/financeiro/socket", { sendFinanceiroUpdated: () => {} });
  stub("../../services/financeiro/lancamentoService", {
    criarLancamentoFinanceiro: async (_tx: unknown, contaId: number, payload: unknown) => {
      lancamentos.push({ contaId, payload });
      return { id: 99 };
    },
  });
  ({ ajustarSaldoContaFinanceira } = require("./contas"));
});
after(() => {
  for (const [id, original] of savedModules) {
    if (original) require.cache[id] = original;
    else delete require.cache[id];
  }
});
beforeEach(() => {
  queries.length = updates.length = lancamentos.length = 0;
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
