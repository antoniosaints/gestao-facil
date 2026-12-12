import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveCoreIaFinancialAccount } from "./coreIaFinancialAccount";
import { prepareCoreIaAction } from "./coreIaPrepareAction";
import { requireContaFinanceiraPadrao } from "../financeiro/contaFinanceiraPadraoService";
import type { CustomData } from "../../helpers/getCustomRequest";

const user = {
  contaId: 10,
  userId: 7,
  email: "teste@example.test",
  permissao: "gerente",
  contaStatus: "ATIVO",
} as CustomData;
const account = (
  id: number,
  nome: string,
  finalidade = "OPERACIONAL",
  contaId = 10,
) => ({ id, nome, finalidade, contaId });
const rows = [
  account(1, "Nubank"),
  account(2, "Nubank PJ"),
  account(3, "Nubank", "CAIXINHA"),
  account(4, "Nubank", "CARTAO"),
  account(5, "Reserva Nubank", "CAIXINHA"),
  account(6, "Cartão Nubank", "CARTAO"),
  account(7, "Nubank", "OPERACIONAL", 99),
  { ...account(8, "Caixa"), ignorarNosCalculos: true },
];
function fixture(accounts = rows) {
  const queries: any[] = [];
  const buscar = (query: any) => {
    queries.push(query);
    // Toda consulta deve aplicar o escopo e a finalidade no banco, inclusive fallbacks.
    assert.equal(query.where.finalidade, "OPERACIONAL");
    assert.equal(query.where.contaId, 10);
    const result = accounts
      .filter((row) => {
        const w = query.where;
        return (
          row.contaId === w.contaId &&
          row.finalidade === w.finalidade &&
          (w.id === undefined || row.id === w.id) &&
          (!w.nome ||
            (typeof w.nome === "string"
              ? row.nome.toLocaleLowerCase() === w.nome.toLocaleLowerCase()
              : row.nome
                  .toLocaleLowerCase()
                  .includes(w.nome.contains.toLocaleLowerCase())))
        );
      })
      .sort((a, b) => a.nome.localeCompare(b.nome));
    return result
      .slice(0, query.take ?? result.length)
      .map((row) => ({ id: row.id, nome: row.nome }));
  };
  const db: any = {
    contasFinanceiro: {
      findMany: async (q: any) => buscar(q),
      findFirst: async (q: any) => buscar(q)[0] ?? null,
    },
    parametrosConta: {
      findUnique: async () => ({ contaFinanceiraPadraoId: 3 }),
    },
  };
  return {
    db,
    queries,
    resolver: (args: any) => resolveCoreIaFinancialAccount(db, args, 10),
  };
}

describe("Core IA — somente contas financeiras operacionais", () => {
  it("lista apenas contas financeiras, sem reservas, controles de cartão ou contas de outro cliente", async () => {
    const { resolver } = fixture();
    const result = await resolver({});
    assert.equal(result.conta, null);
    assert.equal(result.precisaEscolha, true);
    if (!result.conta)
      assert.deepEqual(result.opcoes.map((c) => c.id).sort(), [1, 2, 8]);
  });
  it("nome exato tem precedência sobre contas com nomes semelhantes", async () => {
    const { resolver, queries } = fixture();
    const result = await resolver({ contaFinanceira: "  Nubank  " });
    assert.equal(result.conta?.id, 1);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].where.nome, "Nubank");
  });
  it("nome parcial único resolve somente a conta operacional correspondente", async () => {
    const { resolver } = fixture();
    assert.equal((await resolver({ contaFinanceira: "bank PJ" })).conta?.id, 2);
  });
  it("nome parcial ambíguo pede escolha sem incluir caixinhas ou cartões", async () => {
    const { resolver } = fixture();
    const result = await resolver({ contaFinanceira: "bank" });
    assert.equal(result.conta, null);
    if (!result.conta)
      assert.deepEqual(
        result.opcoes.map((c) => c.id),
        [1, 2],
      );
  });
  it("nomes exatos duplicados entre contas operacionais continuam exigindo escolha", async () => {
    const { resolver } = fixture([
      account(1, "Banco"),
      account(2, "Banco"),
      account(3, "Banco", "CAIXINHA"),
    ]);
    const result = await resolver({ contaFinanceira: "Banco" });
    assert.equal(result.conta, null);
    if (!result.conta) assert.equal(result.opcoes.length, 2);
  });
  it("aceita ID operacional mesmo quando o nome antigo no histórico era diferente", async () => {
    const { resolver } = fixture();
    assert.equal(
      (await resolver({ contaFinanceiraId: 1, contaFinanceira: "Nome antigo" }))
        .conta?.id,
      1,
    );
  });
  for (const id of [3, 4, 5, 6, 7, 999]) {
    it(`rejeita ID interno, estrangeiro ou inexistente (${id}), sem substituir pelo nome`, async () => {
      const { resolver } = fixture();
      const result = await resolver({
        contaFinanceiraId: id,
        contaFinanceira: "Nubank",
      });
      assert.equal(result.conta, null);
      if (!result.conta)
        assert.deepEqual(result.opcoes.map((c) => c.id).sort(), [1, 2, 8]);
    });
  }
  for (const nome of ["Reserva Nubank", "Cartão Nubank", "Inexistente"]) {
    it(`não usa "${nome}" como conta nem escolhe outra silenciosamente`, async () => {
      const { resolver } = fixture();
      const result = await resolver({ contaFinanceira: nome });
      assert.equal(result.conta, null);
      if (!result.conta)
        assert.deepEqual(result.opcoes.map((c) => c.id).sort(), [1, 2, 8]);
    });
  }
  it("com uma conta operacional e várias internas, resolve somente a operacional", async () => {
    const { resolver } = fixture(rows.filter((r) => r.id !== 2 && r.id !== 8));
    assert.equal((await resolver({})).conta?.id, 1);
    const wrong = await resolver({ contaFinanceira: "Reserva Nubank" });
    assert.equal(wrong.conta, null);
  });
  it("não há escolha automática nem opções quando só existem caixinhas e cartões", async () => {
    const { resolver } = fixture(
      rows.filter((r) => r.finalidade !== "OPERACIONAL"),
    );
    const result = await resolver({});
    assert.equal(result.conta, null);
    if (!result.conta) assert.deepEqual(result.opcoes, []);
  });
  it("não usa o nome como heurística de exclusão de contas operacionais legítimas", async () => {
    const { resolver } = fixture([
      account(1, "Cartão da empresa"),
      account(2, "Cartão da empresa", "CARTAO"),
    ]);
    assert.equal(
      (await resolver({ contaFinanceira: "Cartão da empresa" })).conta?.id,
      1,
    );
  });
  it("IDs inválidos são tratados sem enviar valores inválidos ao Prisma", async () => {
    for (const id of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
      const { resolver, queries } = fixture();
      assert.equal((await resolver({ contaFinanceiraId: id })).conta, null);
      assert.ok(queries.every((q) => q.where.id === undefined));
    }
  });
  for (const tipo of ["RECEITA", "DESPESA"]) {
    it(`a revisão de ${tipo} resolve a conta correta e rejeita dados antigos de caixinha/cartão`, async () => {
      const { db, resolver } = fixture();
      const raw = {
        descricao: "Movimento de teste",
        valor: 75.22,
        tipo,
        contaFinanceira: "Nubank",
        data: "2026-12-12",
      };
      const prepare = (args: any) =>
        prepareCoreIaAction(
          "createLancamentoFinanceiro",
          args,
          user,
          db,
          resolver,
        );
      const review = await prepare(raw);
      assert.equal(review.args.contaFinanceiraId, 1);
      assert.deepEqual(
        review.fields.find((f) => f.label === "Conta"),
        { label: "Conta", value: "Nubank" },
      );
      for (const id of [3, 4])
        await assert.rejects(
          prepare({ ...raw, contaFinanceiraId: id }),
          /indisponível/,
        );
    });
  }
  it("revalida um ID anteriormente operacional que passou a ser interno", async () => {
    const accounts = [account(1, "Principal"), account(2, "Secundária")];
    const { resolver } = fixture(accounts);
    assert.equal((await resolver({ contaFinanceiraId: 1 })).conta?.id, 1);
    accounts[0].finalidade = "CAIXINHA";
    const result = await resolver({ contaFinanceiraId: 1 });
    assert.equal(result.conta, null);
    if (!result.conta)
      assert.deepEqual(result.opcoes, [{ id: 2, nome: "Secundária" }]);
  });
  it("a proteção final do serviço financeiro também rejeita IDs internos ou padrão interno", async () => {
    const { db } = fixture();
    for (const id of [3, 4, 7])
      await assert.rejects(
        requireContaFinanceiraPadrao(db, 10, id),
        /invalida/,
      );
    await assert.rejects(
      requireContaFinanceiraPadrao(db, 10),
      /Informe uma conta financeira/,
    );
    assert.equal(await requireContaFinanceiraPadrao(db, 10, 1), 1);
  });
});
