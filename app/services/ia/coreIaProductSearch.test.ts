import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSearchText } from "../../helpers/searchText";
import { searchCoreIaProducts } from "./coreIaProductSearch";
import { prepareCoreIaAction } from "./coreIaPrepareAction";
import type { CustomData } from "../../helpers/getCustomRequest";

const row = (id: number, nome: string, extra: Record<string, any> = {}) => ({
  id, contaId: 7, nome, Uid: `PRO_${id}`, codigo: `SKU-${id}`, nomeVariante: "Padrão",
  preco: 245.9, estoque: 0, minimo: 0, saidas: true, status: "ATIVO", ProdutoBase: null, ...extra,
});

// Simula a collation case/accent insensitive do MySQL e as condições do Prisma.
function fixture(records: ReturnType<typeof row>[]) {
  const queries: any[] = [];
  function matches(record: any, where: any): boolean {
    return Object.entries(where).every(([key, value]: [string, any]) => {
      if (key === "AND") return value.every((condition: any) => matches(record, condition));
      if (key === "OR") return value.some((condition: any) => matches(record, condition));
      if (key === "ProdutoBase") return Boolean(record.ProdutoBase) && matches(record.ProdutoBase, value);
      if (typeof value === "object" && value?.contains !== undefined) return record[key] != null && normalizeSearchText(record[key]).includes(normalizeSearchText(value.contains));
      return typeof value === "string" ? normalizeSearchText(record[key]) === normalizeSearchText(value) : record[key] === value;
    });
  }
  return {
    queries,
    produto: { findMany: async (query: any) => {
      queries.push(query);
      return records.filter(record => matches(record, query.where))
        .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR") || a.id - b.id).slice(0, query.take);
    } },
  };
}

test("encontra o SSD da imagem com conectivos, ordem e espaços diferentes sem trocar a capacidade", async () => {
  const db = fixture([row(1, "ssd de 240 gb"), row(2, "SSD 480GB", { codigo: "SKU-240" }), row(3, "SSD 2400GB"), row(4, "Memória RAM 240GB")]);
  for (const query of ["ssd 240gb", "ssd de 240gb", "SSD240GB", "240 GB ssd", "  SSD   de   240  GB  "]) {
    const result = await searchCoreIaProducts(db, 7, query);
    assert.deepEqual(result.produtos.map(product => product.id), [1], query);
    assert.equal(result.produtos[0].nome, "ssd de 240 gb");
    assert.equal(result.produtos[0].estoque, 0);
    assert.equal(result.buscaIncompleta, false);
  }
  assert.ok(db.queries.every(query => query.where.contaId === 7));
});

test("considera acentos, produto base, variante, SKU e identificadores preservando os rótulos", async () => {
  const db = fixture([
    row(1, "Café de Moído"),
    row(2, "Modelo legado", { nomeVariante: "Azul 240 GB", codigo: "SSD-240-AZ", ProdutoBase: { nome: "Disco SSD", Uid: "PB_SSD" } }),
    row(3, "Broca 2,5mm"),
  ]);
  for (const [query, id] of [["cafe moido", 1], ["SSD240gb azul", 2], ["SSD-240-AZ", 2], ["PRO_2", 2], ["PB_SSD", 2], ["broca 2.5 mm", 3]] as const) {
    assert.deepEqual((await searchCoreIaProducts(db, 7, query)).produtos.map(product => product.id), [id], query);
  }
});

test("não sai da conta nem confunde ausência, nome incompleto e limite de resultados", async () => {
  const db = fixture([row(1, "SSD 240gb", { contaId: 8 }), row(2, "SSD 480gb")]);
  assert.equal((await searchCoreIaProducts(db, 7, "ssd240gb")).produtos.length, 0);
  assert.equal((await searchCoreIaProducts(db, 7, "de do da")).buscaIncompleta, true);
  const broad = fixture(Array.from({ length: 25 }, (_, index) => row(index, `SSD linha ${index}`)));
  const result = await searchCoreIaProducts(broad, 7, "ssd");
  assert.equal(result.produtos.length, 20);
  assert.equal(result.buscaIncompleta, true);
  const partial = fixture([...Array.from({ length: 201 }, (_, index) => row(index, `AAA SSD 2400gb ${index}`)), row(999, "ZZZ SSD 240gb")]);
  const capped = await searchCoreIaProducts(partial, 7, "ssd 240gb");
  assert.equal(capped.produtos.length, 0);
  assert.equal(capped.buscaIncompleta, true);
});

test("mantém variantes ambíguas e prioriza um código exato", async () => {
  const db = fixture([row(1, "SSD de 240GB", { nomeVariante: "Azul" }), row(2, "SSD de 240GB", { nomeVariante: "Preto" })]);
  assert.equal((await searchCoreIaProducts(db, 7, "ssd240gb")).produtos.length, 2);
  assert.deepEqual((await searchCoreIaProducts(db, 7, "SKU-2")).produtos.map(product => product.id), [2]);
});

test("a venda reaproveita a busca por termos e exige desambiguação antes de preparar", async () => {
  const user = { contaId: 7, userId: 1 } as CustomData;
  const db = fixture([row(1, "ssd de 240 gb", { estoque: 5 })]);
  const args = { itens: [{ nome: "ssd240gb", tipo: "PRODUTO", quantidade: 1 }] };
  const prepared = await prepareCoreIaAction("createVendaNova", args, user, db, async () => ({}));
  assert.equal(prepared.args.itens[0].id, 1);
  assert.equal(prepared.args.itens[0].preco, 245.9);
  const ambiguous = fixture([row(1, "ssd de 240 gb", { estoque: 5, nomeVariante: "Azul" }), row(2, "ssd de 240 gb", { estoque: 5, nomeVariante: "Preto" })]);
  await assert.rejects(prepareCoreIaAction("createVendaNova", args, user, ambiguous, async () => ({})), /Qual item.*Azul.*Preto/);
});

test("reposição resolve nome ou código no catálogo sem depender do ID perdido entre mensagens", async () => {
  const user = { contaId: 7, userId: 1 } as CustomData;
  const db = fixture([row(1, "ssd de 240 gb"), row(2, "SSD 480 GB"), row(3, "SSD 240 GB", { contaId: 8 })]);
  for (const produto of ["ssd240gb", "ssd de 240 gb", "SKU-1"]) {
    const prepared = await prepareCoreIaAction("createReposicaoEstoqueProduto", { produto, quantidade: 10 }, user, db, async () => ({}));
    assert.deepEqual(prepared.args, { idProduto: 1, quantidade: 10 });
    assert.equal(prepared.title, "Repor estoque");
    assert.ok(prepared.fields.some(f => f.label === "Produto" && f.value.includes("ssd de 240 gb")));
    assert.ok(prepared.fields.some(f => f.label === "Quantidade" && f.value === "10"));
    assert.ok(!prepared.fields.some(f => /Custo|Nota/.test(f.label)));
  }
  const priced = await prepareCoreIaAction("createReposicaoEstoqueProduto", { produto: "ssd240gb", quantidade: 10.5, valor: 150, nota: "NF123" }, user, db, async () => ({}));
  assert.deepEqual(priced.args, { idProduto: 1, quantidade: 10.5, valor: 150, nota: "NF123" });
});

test("reposição pede somente a escolha de variante e preserva a quantidade, sem sair da conta", async () => {
  const user = { contaId: 7, userId: 1 } as CustomData;
  const args = { produto: "ssd240gb", quantidade: 10 };
  const db = fixture([row(1, "ssd de 240 gb", { nomeVariante: "Azul" }), row(2, "ssd de 240 gb", { nomeVariante: "Preto" })]);
  await assert.rejects(prepareCoreIaAction("createReposicaoEstoqueProduto", args, user, db, async () => ({})), /Qual produto.*Azul.*Preto.*quantidade 10/);
  const foreign = fixture([row(99, "ssd de 240 gb", { contaId: 8 })]);
  await assert.rejects(prepareCoreIaAction("createReposicaoEstoqueProduto", args, user, foreign, async () => ({})), /Produto não encontrado nesta conta/);
  for (const quantidade of [0, -10, 0.0001, Infinity])
    await assert.rejects(prepareCoreIaAction("createReposicaoEstoqueProduto", { ...args, quantidade }, user, db, async () => ({})));
  await assert.rejects(prepareCoreIaAction("createReposicaoEstoqueProduto", { quantidade: 10 }, user, db, async () => ({})));
});
