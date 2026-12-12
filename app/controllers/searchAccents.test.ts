import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../utils/prisma";
import { select2Categorias } from "./financeiro/categorias";
import { select2FiltrosProdutos } from "./produtos/hooks";
import { select2FiltrosVendas } from "./vendas/hooks";
async function call(handler: any, query: any) {
  let body: any;
  await handler(
    { query, customData: { contaId: 7, userId: 1 } },
    {
      json: (data: any) => {
        body = data;
        return data;
      },
    },
  );
  return body;
}
test("seletor de categorias busca caminho completo nos dois sentidos sem alterar rótulos/IDs", async () => {
  // O double retorna dados em memória, sem o PrismaPromise nominal do cliente real.
  const delegate = prisma.categoriaFinanceiro as unknown as {
    findMany(args: any): Promise<any[]>;
  };
  const original = delegate.findMany;
  delegate.findMany = async (args: any) => {
    assert.equal(args.where.contaId, 7);
    return [
      { id: 1, nome: "Alimentação", Uid: "CAT1", parentId: null },
      { id: 2, nome: "Feijão", Uid: "CAT2", parentId: 1 },
      { id: 3, nome: "Feijao preto", Uid: "CAT3", parentId: 1 },
      { id: 4, nome: "Outro grupo", Uid: "CAT4", parentId: null },
      { id: 5, nome: "Receitas", Uid: "CAT5", parentId: null },
      { id: 6, nome: "Empréstimo pessoal", Uid: "CAT6", parentId: 5 },
    ] as any;
  };
  try {
    for (const search of ["feijao", "FEIJÃO", "feija\u0303o"]) {
      const body = await call(select2Categorias, { search });
      assert.deepEqual(
        body.results.map((r: any) => r.id),
        [2, 3],
      );
      assert.match(body.results[0].caminho, /Alimentação.*Feijão/);
    }
    assert.equal(
      (await call(select2Categorias, { search: "alimentacao" })).results.length,
      3,
    );
    for (const search of ["empre", "empré", "emprestimo", "empréstimo", "empre\u0301stimo", "EMPRE"]) {
      const result = await call(select2Categorias, { search });
      assert.deepEqual(result.results.map((r: any) => r.id), [6]);
      assert.match(result.results[0].caminho, /Receitas.*Empréstimo pessoal/);
    }
    assert.deepEqual(
      (
        await call(select2Categorias, { id: "4", search: "feijão" })
      ).results.map((r: any) => r.id),
      [4],
    );
  } finally {
    delegate.findMany = original;
  }
});
test("filtros AJAX de vendas e produtos aceitam acentos equivalentes e preservam seleção por ID", async () => {
  for (const search of ["orcamento", "ORÇAMENTO", "orc\u0327amento"])
    assert.deepEqual(
      (await call(select2FiltrosVendas, { kind: "status", search })).results,
      [{ id: "ORCAMENTO", label: "Orçamento" }],
    );
  assert.deepEqual(
    (
      await call(select2FiltrosProdutos, {
        kind: "maisVendas",
        search: "véndas",
      })
    ).results,
    [{ id: "SIM", label: "Mais vendas" }],
  );
  assert.deepEqual(
    (
      await call(select2FiltrosVendas, {
        kind: "status",
        id: "FATURADO",
        search: "orcamento",
      })
    ).results,
    [{ id: "FATURADO", label: "Faturado" }],
  );
});
