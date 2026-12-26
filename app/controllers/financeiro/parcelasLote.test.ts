import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { prisma } from "../../utils/prisma";
import {
  atualizarIgnoradoMultiplasParcelas,
  deletarMultiplasParcelas,
  estornarMultiplasParcelas,
  pagarMultiplasParcelas,
  parseIdsDoLote,
} from "./parcelasLote";

test("normaliza IDs sem duplicatas nem inteiros fora do intervalo do banco", () => {
  assert.deepEqual(
    parseIdsDoLote([81, "81", 82, -1, 0, null, "x", 2_147_483_648]),
    [81, 82],
  );
  assert.deepEqual(parseIdsDoLote("81"), []);
});

test("lote sem itens elegíveis responde com zero e motivos sem consultar outra conta", async (t) => {
  const originalFind = prisma.parcelaFinanceiro.findMany;
  const originalTransaction = prisma.$transaction;
  t.after(() => {
    prisma.parcelaFinanceiro.findMany = originalFind;
    prisma.$transaction = originalTransaction;
  });
  const find = async (query: any) => {
    assert.equal(query.where.lancamento.contaId, 10);
    assert.deepEqual(query.where.id.in, [999]);
    return [];
  };
  prisma.parcelaFinanceiro.findMany = find as any;
  prisma.$transaction = (async (operation: any) =>
    operation({
      lancamentoFinanceiro: {
        findMany: async (query: any) => {
          assert.equal(query.where.contaId, 10);
          return [];
        },
      },
      parcelaFinanceiro: { findMany: find, groupBy: async () => [] },
    })) as any;
  for (const [handler, field] of [
    [pagarMultiplasParcelas, "efetivadas"],
    [estornarMultiplasParcelas, "estornadas"],
    [deletarMultiplasParcelas, "excluidas"],
    [atualizarIgnoradoMultiplasParcelas, "atualizadas"],
  ] as const) {
    let status = 0;
    let body: any;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json(value: unknown) {
        body = value;
        return this;
      },
    } as unknown as Response;
    await handler(
      {
        customData: { contaId: 10 },
        body: {
          parcelas: [999],
          ignorado: true,
          dataPagamento: "2026-12-10",
          metodoPagamento: "PIX",
        },
      } as unknown as Request,
      res,
    );
    assert.equal(status, 200);
    assert.equal(body.data[field], 0);
    assert.deepEqual(body.data.ignoradas, [
      {
        id: 999,
        motivo: "Parcela não encontrada ou indisponível nesta conta.",
      },
    ]);
  }
});

test("rejeita entradas globais inválidas antes de realizar operações", async () => {
  for (const [handler, requestBody] of [
    [pagarMultiplasParcelas, { parcelas: [81], metodoPagamento: "INVALIDO" }],
    [atualizarIgnoradoMultiplasParcelas, { parcelas: [81], ignorado: "false" }],
    [deletarMultiplasParcelas, { parcelas: [] }],
  ] as const) {
    let status = 0;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {
        return this;
      },
    } as unknown as Response;
    await handler(
      { customData: { contaId: 10 }, body: requestBody } as unknown as Request,
      res,
    );
    assert.equal(status, 400);
  }
});
