import assert from "node:assert/strict";
import test from "node:test";
import Decimal from "decimal.js";
import type { Prisma, PrismaClient } from "../../../generated";
import {
  conflitoParcela,
  MOTIVO_PARCELA_INDISPONIVEL,
  separarParcelasEditaveis,
  tentarItemDoLote,
} from "./parcelasLoteService";
import { motivoMovimentacaoProtegida } from "./lancamentoEmprestimoPolicy";

test("separa movimentações protegidas e IDs de outra conta sem bloquear as parcelas permitidas", () => {
  const row = {
    id: 1,
    numero: 1,
    pago: false,
    valor: new Decimal(50),
    contaFinanceira: null,
    contaFinanceiraLancamento: null,
    lancamentoId: 10,
    cartaoId: null,
    temCobranca: false,
    origemSistema: "MANUAL" as const,
    lancamentoTemCartao: false,
  };
  const result = separarParcelasEditaveis(
    [
      row,
      { ...row, id: 2, origemSistema: "EMPRESTIMO" },
      { ...row, id: 3, lancamentoTemCartao: true },
    ],
    [1, 2, 3, 999],
  );
  assert.deepEqual(
    result.aplicar.map((item) => item.id),
    [1],
  );
  assert.equal(result.ignoradas.length, 3);
  assert.deepEqual(result.ignoradas[0], {
    id: 999,
    motivo: MOTIVO_PARCELA_INDISPONIVEL,
  });
  assert.deepEqual(
    separarParcelasEditaveis(
      [{ ...row, lancamentoTemCartao: true }],
      [1],
      true,
    ).aplicar.map((item) => item.id),
    [1],
  );
});

test("mantém os impedimentos de empréstimos, caixinhas e movimentos técnicos mesmo ao permitir compras no cartão", () => {
  for (const origem of ["EMPRESTIMO", "CAIXINHA", "CARTAO"])
    assert.ok(motivoMovimentacaoProtegida(origem, false, true));
  assert.equal(motivoMovimentacaoProtegida("MANUAL", false), null);
  assert.equal(motivoMovimentacaoProtegida("MANUAL", true, true), null);
});

test("transação desfaz somente o item que falhou por regra de negócio", async () => {
  const calls: string[] = [];
  const db = {
    $transaction: async (
      operation: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => {
      calls.push("begin");
      try {
        const result = await operation({} as Prisma.TransactionClient);
        calls.push("commit");
        return result;
      } catch (error) {
        calls.push("rollback");
        throw error;
      }
    },
  } as unknown as Pick<PrismaClient, "$transaction">;
  const skipped = await tentarItemDoLote(db, 81, async () => {
    calls.push("operação");
    throw conflitoParcela("Última parcela");
  });
  assert.deepEqual(skipped, { id: 81, motivo: "Última parcela" });
  assert.deepEqual(calls, ["begin", "operação", "rollback"]);
  assert.equal(await tentarItemDoLote(db, 82, async () => {}), null);
});

test("falha técnica é propagada para interromper os itens restantes", async () => {
  const db = {
    $transaction: async (
      operation: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => operation({} as Prisma.TransactionClient),
  } as unknown as Pick<PrismaClient, "$transaction">;
  const failure = new Error("Falha técnica");
  await assert.rejects(
    tentarItemDoLote(db, 1, async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
});
