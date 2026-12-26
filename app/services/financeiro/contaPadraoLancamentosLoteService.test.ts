import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "../../../generated";
import {
  alterarContaPadraoLancamentosLote,
  parseContaPadraoLote,
} from "./contaPadraoLancamentosLoteService";

const row = (id = 12, extra = {}) => ({
  id,
  origemSistema: "MANUAL",
  contasFinanceiroId: 9,
  parcelas: [],
  _count: { parcelas: 0 },
  ...extra,
});
function setup(rows = [row()], contaValida = true) {
  const updates: any[] = [];
  const tx = {
    $queryRaw: async () => [],
    contasFinanceiro: {
      findFirst: async (query: any) => {
        assert.deepEqual(query.where, {
          id: 21,
          contaId: 10,
          finalidade: "OPERACIONAL",
        });
        return contaValida ? { id: 21 } : null;
      },
    },
    lancamentoFinanceiro: {
      findMany: async (query: any) => {
        assert.equal(query.where.contaId, 10);
        return rows;
      },
      updateMany: async (query: any) => {
        updates.push(query);
        return { count: rows.length };
      },
    },
    parcelaFinanceiro: {
      updateMany: () => {
        throw new Error("Não deve gravar parcelas");
      },
    },
  };
  const db = {
    $transaction: async (fn: any) => fn(tx),
  } as unknown as PrismaClient;
  return { db, updates };
}

test("valida o ID da conta padrão sem aceitar nulo, booleano, arrays ou decimais", () => {
  assert.equal(parseContaPadraoLote("21"), 21);
  for (const value of [
    null,
    undefined,
    "",
    false,
    true,
    [],
    {},
    -1,
    0,
    1.5,
    "x",
    "1.5",
    2_147_483_648,
  ])
    assert.throws(() => parseContaPadraoLote(value), { status: 400 });
});

test("atualiza somente o padrão dos cabeçalhos, com isolamento e IDs sem duplicatas", async () => {
  const { db, updates } = setup([row(12), row(13)]);
  assert.deepEqual(
    await alterarContaPadraoLancamentosLote(db, 10, [13, 12, 12], 21),
    { count: 2 },
  );
  assert.deepEqual(updates, [
    {
      where: { contaId: 10, id: { in: [12, 13] } },
      data: { contasFinanceiroId: 21 },
    },
  ]);
});

test("conta de outro tenant ou de finalidade não operacional não pode ser usada", async () => {
  const { db, updates } = setup([row()], false);
  await assert.rejects(alterarContaPadraoLancamentosLote(db, 10, [12], 21), {
    status: 400,
  });
  assert.equal(updates.length, 0);
});

test("seleção indisponível aborta o lote inteiro sem revelar registros externos", async () => {
  const { db, updates } = setup([row()]);
  await assert.rejects(
    alterarContaPadraoLancamentosLote(db, 10, [12, 99], 21),
    { status: 409, code: "lancamentos_indisponiveis" },
  );
  assert.equal(updates.length, 0);
});

test("preserva as restrições de empréstimos, planejamento e cartões", async () => {
  for (const extra of [
    { origemSistema: "EMPRESTIMO" },
    { origemSistema: "CAIXINHA" },
    { origemSistema: "CARTAO" },
    { parcelas: [{ id: 80 }] },
  ]) {
    const { db, updates } = setup([row(12, extra)]);
    await assert.rejects(alterarContaPadraoLancamentosLote(db, 10, [12], 21), {
      status: 409,
      code: "lancamento_protegido",
    });
    assert.equal(updates.length, 0);
  }
});

test("bloqueia mudança que reatribuiria quitação legada por herança do cabeçalho", async () => {
  const { db, updates } = setup([row(12, { _count: { parcelas: 1 } })]);
  await assert.rejects(alterarContaPadraoLancamentosLote(db, 10, [12], 21), {
    status: 409,
    code: "quitacao_sem_conta_propria",
  });
  assert.equal(updates.length, 0);
});

test("permite conta já aplicada sem tocar parcelas, mesmo havendo quitação legada", async () => {
  const { db, updates } = setup([
    row(12, { contasFinanceiroId: 21, _count: { parcelas: 1 } }),
  ]);
  assert.deepEqual(await alterarContaPadraoLancamentosLote(db, 10, [12], 21), {
    count: 1,
  });
  assert.equal(updates.length, 1);
});

test("dados básicos adicionais entram na mesma alteração de cabeçalho", async () => {
  const { db, updates } = setup();
  await alterarContaPadraoLancamentosLote(db, 10, [12], 21, {
    categoriaId: 5,
    clienteId: null,
  });
  assert.deepEqual(updates[0].data, {
    categoriaId: 5,
    clienteId: null,
    contasFinanceiroId: 21,
  });
});
