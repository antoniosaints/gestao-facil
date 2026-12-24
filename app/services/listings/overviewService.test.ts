import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Request, Response } from 'express';

const calls: Array<{ model: string; args: any }> = [];
let saleGroups: any[], orderGroups: any[], serviceGroups: any[], peopleGroups: any[], prices: any;
let allowed = true;
const old = new Map<string, NodeModule | undefined>();
function stub(path: string, exports: unknown) {
  const id = require.resolve(path); old.set(id, require.cache[id]);
  require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
}
const now = new Date();
const late = new Date(now.getTime() - 3 * 86400000), future = new Date(now.getTime() + 3 * 86400000);
const financial = [
  { contaId: 23, clienteId: 7, tipo: 'RECEITA', valorTotal: 100, parcelas: [{ pago: true, vencimento: late }, { pago: false, vencimento: late }] },
  { contaId: 23, clienteId: 7, tipo: 'DESPESA', valorTotal: 50, parcelas: [{ pago: true, vencimento: late }] },
  { contaId: 23, clienteId: 8, tipo: 'RECEITA', valorTotal: 30, parcelas: [{ pago: false, vencimento: future }] },
  { contaId: 42, clienteId: 7, tipo: 'RECEITA', valorTotal: 999, parcelas: [{ pago: false, vencimento: late }] },
];
function matches(row: any, where: any): boolean {
  if (where.contaId != null && row.contaId !== where.contaId) return false;
  if (where.clienteId != null && row.clienteId !== where.clienteId) return false;
  if (where.tipo && row.tipo !== where.tipo) return false;
  if (where.AND && !where.AND.every((condition: any) => matches(row, condition))) return false;
  if (where.parcelas) {
    const parcelMatches = (item: any, condition: any) => (condition.pago == null || item.pago === condition.pago) && (!condition.vencimento?.lt || item.vencimento < condition.vencimento.lt);
    if (where.parcelas.some && !row.parcelas.some((item: any) => parcelMatches(item, where.parcelas.some))) return false;
    if (where.parcelas.none && row.parcelas.some((item: any) => parcelMatches(item, where.parcelas.none))) return false;
  }
  return true;
}
const db = {
  clientesFornecedores: { groupBy: async (args: any) => { calls.push({ model: 'clientes', args }); return peopleGroups; } },
  vendas: { groupBy: async (args: any) => { calls.push({ model: 'vendas', args }); return saleGroups; } },
  ordensServico: { groupBy: async (args: any) => { calls.push({ model: 'ordens', args }); return orderGroups; } },
  servicos: {
    groupBy: async (args: any) => { calls.push({ model: 'servicos', args }); return serviceGroups; },
    aggregate: async (args: any) => { calls.push({ model: 'precos', args }); return prices; },
  },
  lancamentoFinanceiro: { aggregate: async (args: any) => {
    calls.push({ model: 'financeiro', args });
    const rows = financial.filter(row => matches(row, args.where));
    return { _count: { id: rows.length }, _sum: { valorTotal: rows.reduce((sum, row) => sum + row.valorTotal, 0) } };
  } },
};
let getListingOverview: typeof import('./overviewService')['getListingOverview'];
let controller: typeof import('../../controllers/listings/overview')['listingOverviewController'];
before(() => {
  stub('../../utils/prisma', { prisma: db });
  stub('../../helpers/userPermission', { hasPermission: async () => allowed });
  ({ getListingOverview } = require('./overviewService'));
  ({ listingOverviewController: controller } = require('../../controllers/listings/overview'));
});
after(() => { for (const [id, value] of old) { if (value) require.cache[id] = value; else delete require.cache[id]; } });
beforeEach(() => {
  calls.length = 0; allowed = true;
  peopleGroups = [
    { tipo: 'CLIENTE', status: 'ATIVO', _count: { id: 8 } },
    { tipo: 'CLIENTE', status: 'INATIVO', _count: { id: 2 } },
    { tipo: 'FORNECEDOR', status: 'ATIVO', _count: { id: 3 } },
    { tipo: 'FORNECEDOR', status: 'BLOQUEADO', _count: { id: 1 } },
  ];
  saleGroups = [
    { status: 'FATURADO', faturado: true, _count: { id: 2 }, _sum: { valor: '200' } },
    { status: 'FINALIZADO', faturado: false, _count: { id: 1 }, _sum: { valor: '50' } },
    { status: 'PENDENTE', faturado: true, _count: { id: 1 }, _sum: { valor: '25' } },
    { status: 'PENDENTE', faturado: false, _count: { id: 1 }, _sum: { valor: '10' } },
    { status: 'ORCAMENTO', faturado: false, _count: { id: 3 }, _sum: { valor: '30' } },
  ];
  orderGroups = [{ status: 'ABERTA', _count: { id: 12 } }, { status: 'FATURADA', _count: { id: 8 } }];
  serviceGroups = [{ status: true, _count: { id: 10 } }, { status: false, _count: { id: 2 } }];
  prices = { _avg: { preco: '25.5' }, _min: { preco: '0' }, _max: { preco: '50' } };
});
test('vendas somam faturamento reconhecido uma única vez e preservam o escopo do cliente', async () => {
  const result = await getListingOverview('vendas', 23, 7);
  assert.equal(result.total, 8);
  assert.deepEqual(result.values, { faturamento: '275.00', ticketMedio: '68.75' });
  assert.equal(result.groups.find(group => group.key === 'PENDENTE')?.count, 2);
  assert.deepEqual(calls[0].args.where, { contaId: 23, clienteId: 7 });
  assert.equal(calls[0].args.take, undefined);
});
test('ordens retornam os totais do conjunto completo, sem depender da paginação', async () => {
  const result = await getListingOverview('ordens', 23, 7);
  assert.equal(result.total, 20);
  assert.deepEqual(result.groups.map(group => group.count), [12, 8]);
  assert.deepEqual(calls[0].args.where, { contaId: 23, clienteId: 7 });
});
test('serviços usam agregados do catálogo e diferenciam preço zero de preço indisponível', async () => {
  const result = await getListingOverview('servicos', 23);
  assert.equal(result.total, 12);
  assert.equal(result.values?.minimo, '0');
  assert.deepEqual(result.groups.map(group => group.key), ['ATIVO', 'INATIVO']);
  assert.ok(calls.every(call => call.args.where.contaId === 23));
  serviceGroups = []; prices = { _avg: { preco: null }, _min: { preco: null }, _max: { preco: null } };
  const empty = await getListingOverview('servicos', 23);
  assert.equal(empty.total, 0); assert.equal(empty.values?.medio, null);
});
test('financeiro usa parcelas, mantém parcial em atraso e exclui outros clientes e contas', async () => {
  const result = await getListingOverview('lancamentos', 23, 7);
  const metrics = Object.fromEntries(result.groups.map(group => [group.key, group]));
  assert.equal(result.total, 2);
  assert.equal(metrics.RECEITA.value, '100');
  assert.equal(metrics.DESPESA.value, '50');
  assert.equal(metrics.PENDENTE.count, 1);
  assert.equal(metrics.ATRASADO.count, 1);
  assert.equal(metrics.PARCIAL.count, 1);
  assert.equal(metrics.PAGO.count, 1);
  assert.ok(calls.every(call => call.args.where.contaId === 23 && call.args.where.clienteId === 7));
});
test('o controller rejeita clientes inválidos e acesso sem permissão', async () => {
  let status = 200, body: any;
  const res = { status(value: number) { status = value; return this; }, json(value: any) { body = value; return this; } } as Response;
  const req = { customData: { contaId: 23 }, query: { clienteId: 'invalid' } } as unknown as Request;
  await controller('ordens')(req, res);
  assert.equal(status, 400); assert.equal(calls.length, 0);
  allowed = false;
  await controller('lancamentos')({ ...req, query: {} } as unknown as Request, res);
  assert.equal(status, 403); assert.equal(calls.length, 0); assert.ok(body.message);
});

test('clientes agregam tipo e situação uma vez por cadastro e isolam a empresa, inclusive sem registros', async () => {
  const result = await getListingOverview('clientes', 23);
  assert.equal(result.total, 14);
  assert.deepEqual(Object.fromEntries(result.groups.map(group => [group.key, group.count])), {
    CLIENTE: 10, FORNECEDOR: 4, ATIVO: 11, INATIVO: 2, BLOQUEADO: 1,
  });
  assert.deepEqual(calls[0].args, { by: ['tipo', 'status'], where: { contaId: 23 }, _count: { id: true } });
  peopleGroups = [];
  const empty = await getListingOverview('clientes', 23);
  assert.equal(empty.total, 0);
  assert.ok(empty.groups.every(group => group.count === 0));
});
