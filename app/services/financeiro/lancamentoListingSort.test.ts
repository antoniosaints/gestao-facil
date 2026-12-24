import assert from 'node:assert/strict';
import test from 'node:test';
import Decimal from 'decimal.js';
import { isDerivedListingSort, listingSortValue, rankedLancamentoPageIds } from './lancamentoListingSort';

const part = (numero: number, vencimento: string, pago = false, dataPagamento: string | null = null, valor = '50') => ({
  numero, vencimento: new Date(vencimento), pago,
  dataPagamento: dataPagamento ? new Date(dataPagamento) : null, valor: new Decimal(valor),
});
test('as datas ordenadas correspondem às datas visíveis, excluindo a entrada e mantendo quitação ausente enquanto houver parcela aberta', () => {
  const paid = [
    part(0, '2026-01-01', true, '2026-01-01'),
    part(1, '2026-02-01', true, '2026-05-01'),
    part(2, '2026-03-01', true, '2026-03-05'),
  ];
  assert.equal(listingSortValue(paid, 'vencimento'), Date.parse('2026-03-01'));
  assert.equal(listingSortValue(paid, 'quitacao'), Date.parse('2026-03-05'));
  const open = [...paid, part(3, '2026-04-01'), part(4, '2026-06-01')];
  assert.equal(listingSortValue(open, 'vencimento'), Date.parse('2026-04-01'));
  assert.equal(listingSortValue(open, 'quitacao'), null);
  assert.equal(listingSortValue([paid[0]], 'vencimento'), null);
  assert.equal(listingSortValue([], 'quitacao'), null);
});
test('ordena pelo total das parcelas, incluindo entrada, com precisão decimal', () => {
  assert.equal(listingSortValue([part(0, '2026-01-01', true, null, '0.1'), part(1, '2026-02-01', false, null, '0.2')], 'valorTotal')?.toString(), '0.3');
});
test('ranqueia o conjunto completo em lotes e pagina sem repetir registros, preservando os filtros e a empresa', async () => {
  const source = Array.from({ length: 505 }, (_, index) => ({
    id: index + 1, tipo: index % 2 ? 'DESPESA' : 'RECEITA', status: 'PAGO',
    parcelas: [part(1, new Date(Date.UTC(2026, 0, 1) + (505 - index) * 86400000).toISOString(), true, index === 504 ? null : '2026-01-01')],
  }));
  const calls: any[] = [];
  const db = { lancamentoFinanceiro: { findMany: async (args: any) => {
    calls.push(args);
    return source.filter(item => item.id > args.where.AND[1].id.gt).slice(0, args.take);
  } } } as any;
  const where = { contaId: 23, clienteId: 7, tipo: 'RECEITA' as const };
  assert.deepEqual(await rankedLancamentoPageIds(23, where, { field: 'vencimento', order: 'asc', page: 1, pageSize: 3 }, db), [505, 504, 503]);
  assert.deepEqual(await rankedLancamentoPageIds(23, where, { field: 'vencimento', order: 'asc', page: 2, pageSize: 3 }, db), [502, 501, 500]);
  assert.deepEqual(await rankedLancamentoPageIds(23, where, { field: 'vencimento', order: 'desc', page: 1, pageSize: 3 }, db), [1, 2, 3]);
  assert.ok(calls.every(call => call.where.AND[0] === where && call.where.AND[1].contaId === 23 && call.take === 500));
  assert.ok(calls.some(call => call.where.AND[1].id.gt === 500));
  assert.deepEqual(await rankedLancamentoPageIds(23, where, { field: 'quitacao', order: 'desc', page: 169, pageSize: 3 }, db), [505]);
  assert.deepEqual(await rankedLancamentoPageIds(23, where, { field: 'tipo', order: 'asc', page: 1, pageSize: 3 }, db), [2, 4, 6]);
  assert.equal(isDerivedListingSort('quitacao'), true);
  assert.equal(isDerivedListingSort('qualquer-coisa'), false);
});
