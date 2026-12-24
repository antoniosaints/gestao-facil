import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Request, Response } from 'express';
const calls: any[] = [];
const model = { findMany: async (args: any) => { calls.push(args); return []; }, count: async () => 0 };
const saved = new Map<string, NodeModule | undefined>();
function stub(path: string, exports: unknown) { const id = require.resolve(path); saved.set(id, require.cache[id]); require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule; }
let sales: typeof import('../vendas/mobile')['ListagemMobileVendas'];
let orders: typeof import('../servicos/table_ordens')['ListagemMobileOrdens'];
let services: typeof import('../servicos/servicos')['mobileServico'];
let people: typeof import('../clientes/mobile')['ListagemMobileClientes'];
before(() => {
  stub('../../utils/prisma', { prisma: { vendas: model, ordensServico: model, servicos: model, clientesFornecedores: model } });
  stub('../../services/contas/storeModulesService', { contaHasActiveModule: async () => false });
  stub('../../services/clientes/clienteScoreService', { scoresDaPagina: async () => new Map() });
  people = require('../clientes/mobile').ListagemMobileClientes;
  sales = require('../vendas/mobile').ListagemMobileVendas;
  orders = require('../servicos/table_ordens').ListagemMobileOrdens;
  services = require('../servicos/servicos').mobileServico;
});
after(() => { for (const [id, value] of saved) { if (value) require.cache[id] = value; else delete require.cache[id]; } });
beforeEach(() => { calls.length = 0; });
async function run(handler: typeof sales, query: Record<string, string>) {
  let body: any;
  const res = { json(value: any) { body = value; return this; }, status() { return this; } } as unknown as Response;
  await handler({ customData: { contaId: 23 }, query: { page: '1', limit: '10', ...query } } as unknown as Request, res);
  assert.ok(body.pagination);
  return calls[0].where;
}
for (const status of ['PENDENTE', 'ORCAMENTO', 'ANDAMENTO']) test(`vendas mobile respeitam o status ${status} do card`, async () => {
  const where = await run(sales, { status, clienteId: '7' });
  assert.deepEqual(where, { contaId: 23, status, clienteId: 7 });
});
test('OS mobile aplica o status do card sem remover o cliente', async () => {
  assert.deepEqual(await run(orders, { status: 'ABERTA', clienteId: '7' }), { contaId: 23, clienteId: 7, status: 'ABERTA' });
});
test('serviços inativos usam false no banco e preservam o texto de busca', async () => {
  const where = await run(services, { status: 'INATIVO', search: ' manutenção ' });
  assert.equal(where.status, false); assert.equal(where.contaId, 23);
  assert.deepEqual(where.OR[0], { nome: { contains: 'manutenção' } });
});

test('clientes mobile combinam tipo e situação, mantêm busca por documento e isolam a empresa', async () => {
  const where = await run(people, { tipo: 'FORNECEDOR', status: 'BLOQUEADO', search: ' 1234 ' });
  assert.equal(where.contaId, 23);
  assert.equal(where.tipo, 'FORNECEDOR');
  assert.equal(where.status, 'BLOQUEADO');
  assert.ok(where.OR.some((condition: any) => condition.documento?.contains === '1234'));
});
