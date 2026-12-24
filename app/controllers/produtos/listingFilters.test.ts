import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Request, Response } from 'express';

// Exercita a consulta e paginação do controller sem conectar a um banco real.
const minimo = { name: 'minimo', modelName: 'Produto', typeName: 'Decimal' };
const variant = (id: number, estoque: number, minimum: number, control = true) => ({
  id, estoque, minimo: minimum, controlaEstoque: control, contaId: 23,
  nome: `Produto ${id}`, status: 'ATIVO', unidade: 'kg', preco: 10,
});
const bases = [
  { id: 1, variantes: [variant(11, 0, 1), variant(12, 10, 1)] },
  { id: 2, variantes: [variant(21, 0.5, 0.75)] },
  { id: 3, variantes: [variant(31, 0, 1, false)] },
  { id: 4, variantes: [variant(41, 20, 10)] },
  { id: 5, variantes: [variant(51, -1, 0)] },
  { id: 6, variantes: [variant(61, 1, 1)] },
].map(base => ({ ...base, contaId: 23, nome: `Produto ${base.id}`, status: 'ATIVO', categoriaId: 7 }));
const foreign = { id: 99, contaId: 42, nome: 'Outra conta', variantes: [variant(991, 0, 1)] };
const queries: any[] = [];
function matches(row: any, where: any): boolean {
  if (!where) return true;
  if (where.contaId != null && row.contaId !== where.contaId) return false;
  if (where.status && row.status !== where.status) return false;
  if (where.categoriaId != null && row.categoriaId !== where.categoriaId) return false;
  if (where.controlaEstoque != null && row.controlaEstoque !== where.controlaEstoque) return false;
  if (where.variantes?.some && !row.variantes.some((item: any) => matches(item, where.variantes.some))) return false;
  if (where.estoque) {
    const limit = where.estoque.lte;
    const upper = typeof limit === 'object' ? row[limit.name] : limit;
    if (where.estoque.gt != null && row.estoque <= where.estoque.gt) return false;
    if (upper != null && row.estoque > upper) return false;
  }
  return true;
}
const allBases = [...bases, foreign];
const allVariants = allBases.flatMap(base => base.variantes.map(row => ({ ...row, contaId: base.contaId, ProdutoBase: base, produtoBaseId: base.id })));
function model(rows: any[]) {
  return {
    fields: { minimo },
    count: async ({ where }: any) => rows.filter(row => matches(row, where)).length,
    findMany: async (args: any) => {
      queries.push(args);
      assert.equal(args.take, 1, 'o recorte de estoque deve manter paginação no banco');
      return rows.filter(row => matches(row, args.where)).slice(args.skip, args.skip + args.take);
    },
  };
}
const db = { produtoBase: model(allBases), produto: model(allVariants) };
const saved = new Map<string, NodeModule | undefined>();
let tableProdutos: typeof import('./table')['tableProdutos'];
let filters: typeof import('./listingFilters');
before(() => {
  const id = require.resolve('../../utils/prisma');
  saved.set(id, require.cache[id]);
  require.cache[id] = { id, filename: id, loaded: true, exports: { prisma: db } } as NodeModule;
  filters = require('./listingFilters');
  ({ tableProdutos } = require('./table'));
});
after(() => {
  for (const [id, original] of saved) {
    if (original) require.cache[id] = original;
    else delete require.cache[id];
  }
});
beforeEach(() => { queries.length = 0; });

async function list(query: Record<string, string>) {
  let body: any;
  const res = { json(value: any) { body = value; return this; } } as Response;
  await tableProdutos({ customData: { contaId: 23 }, query: { page: '1', pageSize: '1', ...query } } as unknown as Request, res);
  return body;
}
for (const listingMode of ['base', 'variante']) {
  test(`${listingMode}: estoque baixo exclui zerados, negativos e estoque livre antes da paginação`, async () => {
    const result = await list({ listingMode, estoqueBaixo: 'BAIXO', page: '2' });
    assert.equal(result.total, 2);
    assert.equal(result.totalPages, 2);
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0].id, listingMode === 'base' ? 6 : 61);
    assert.equal(queries[0].skip, 1);
    const condition = listingMode === 'base' ? queries[0].where.variantes.some : queries[0].where;
    assert.equal(condition.estoque.lte, minimo);
    assert.equal(condition.estoque.gt, 0);
    assert.equal(condition.controlaEstoque, true);
    assert.equal(condition.contaId, 23);
  });
  test(`${listingMode}: esgotados inclui saldo negativo e respeita a conta`, async () => {
    const result = await list({ listingMode, estoqueBaixo: 'ESGOTADO', page: '2' });
    assert.equal(result.total, 2);
    assert.equal(result.data[0].id, listingMode === 'base' ? 5 : 51);
    assert.equal(queries[0].where.contaId, 23);
  });
}
test('produto base aparece quando uma variante está esgotada mesmo que outra tenha saldo', async () => {
  const result = await list({ listingMode: 'base', estoqueBaixo: 'ESGOTADO' });
  assert.equal(result.data[0].id, 1);
});
test('opções anteriores do filtro continuam válidas e entradas desconhecidas são ignoradas', () => {
  assert.equal(filters.parseProdutoListingFilters({ estoqueBaixo: 'SIM' }).estoqueBaixo, 'SIM');
  assert.equal(filters.parseProdutoListingFilters({ estoqueBaixo: 'invalido' }).estoqueBaixo, 'TODOS');
  assert.equal(filters.isProdutoVariantLowStock({ controlaEstoque: true, estoque: 0, minimo: 1 }), true);
});
