import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paginaClientesPorScore, scoresDaPagina } from './clienteScoreService';
import { calcularScoreCliente } from './clienteFinanceiroPolicy';

test('consulta em lote mantém isolamento de conta, clientes da página e exclusões financeiras', async () => {
  const now = new Date('2026-12-21T12:00:00-03:00');
  let calls = 0;
  const parcela = { id: 1, valor: 150, valorPago: null, pago: false, vencimento: new Date('2026-11-01'), dataPagamento: null, lancamento: { clienteId: 7, tipo: 'RECEITA' as const } };
  const db: any = { parcelaFinanceiro: { findMany: async ({ where }: any) => {
    calls++;
    assert.deepEqual(where.lancamento, { contaId: 42, clienteId: { in: [7, 8] }, tipo: 'RECEITA', ignorado: false });
    assert.equal(where.ignorado, false);
    assert.deepEqual(where.NOT.lancamento.origemSistema.in, ['CARTAO', 'CAIXINHA']);
    assert.ok(where.OR.length > 0, 'preserva a política de contas ignoradas');
    assert.equal(where.AND[0].OR[0].pago, false);
    return [parcela];
  } } };
  const result = await scoresDaPagina(42, [{ id: 7 }, { id: 8 }], now, db);
  assert.equal(calls, 1);
  assert.deepEqual(result.get(7), calcularScoreCliente([parcela], now));
  assert.equal(result.get(8)?.faixa, 'SEM_HISTORICO');
  assert.equal(result.has(9), false);
  assert.equal((await scoresDaPagina(42, [], now, db)).size, 0);
  assert.equal(calls, 1);
});

function setupRanking() {
  const now = new Date('2026-12-21T12:00:00-03:00');
  const clientes = [
    ...Array.from({ length: 505 }, (_, index) => ({ id: index + 1, contaId: 42, nome: `Cliente ${index + 1}`, status: 'ATIVO', tipo: 'CLIENTE' })),
    { id: 900, contaId: 99, nome: 'Cliente de outra conta', status: 'ATIVO', tipo: 'CLIENTE' },
    { id: 901, contaId: 42, nome: 'Cliente inativo', status: 'INATIVO', tipo: 'CLIENTE' },
    { id: 902, contaId: 42, nome: 'Fora da busca', status: 'ATIVO', tipo: 'CLIENTE' },
    { id: 903, contaId: 42, nome: 'Cliente fornecedor', status: 'ATIVO', tipo: 'FORNECEDOR' },
  ];
  const parcelas = [502, 505, 900, 901, 902, 903].map(id => ({
    id, valor: 100, valorPago: 100, pago: true, vencimento: new Date('2026-12-01T03:00:00Z'), dataPagamento: new Date('2026-12-01T10:00:00Z'), lancamento: { clienteId: id, tipo: 'RECEITA' as const },
  }));
  parcelas.push({ id: 1, valor: 100, valorPago: null as any, pago: false, vencimento: new Date('2026-09-01T03:00:00Z'), dataPagamento: null as any, lancamento: { clienteId: 1, tipo: 'RECEITA' } });
  const scans: number[] = [], financialBatches: number[][] = [], fullPages: number[][] = [];
  function matches(row: any, where: any): boolean {
    return Object.entries(where).every(([key, value]: [string, any]) => {
      if (key === 'AND') return value.every((condition: any) => matches(row, condition));
      if (key === 'OR') return value.some((condition: any) => matches(row, condition));
      if (typeof value === 'object') {
        if (value.gt != null) return row[key] > value.gt;
        if (value.in) return value.in.includes(row[key]);
        if (value.contains) return row[key].includes(value.contains);
      }
      return row[key] === value;
    });
  }
  const db: any = {
    clientesFornecedores: { findMany: async (query: any) => {
      assert.equal(query.where.AND[1].contaId, 42);
      const rows = clientes.filter(row => matches(row, query.where));
      if (query.select) {
        assert.deepEqual(query.select, { id: true });
        assert.deepEqual(query.orderBy, { id: 'asc' });
        scans.push(query.take);
        return rows.sort((a, b) => a.id - b.id).slice(0, query.take).map(row => ({ id: row.id }));
      }
      fullPages.push(query.where.AND[1].id.in);
      return rows.reverse(); // A ordem devolvida pelo banco não pode substituir o ranking.
    } },
    parcelaFinanceiro: { findMany: async ({ where }: any) => {
      assert.equal(where.lancamento.contaId, 42);
      const ids = where.lancamento.clienteId.in;
      financialBatches.push(ids);
      return parcelas.filter(p => ids.includes(p.lancamento.clienteId));
    } },
  };
  const where = { contaId: 42, status: 'ATIVO' as const, tipo: 'CLIENTE' as const, OR: [{ nome: { contains: 'Cliente' } }] };
  return { db, where, now, scans, financialBatches, fullPages };
}

test('score decrescente é global, inclusive quando os maiores IDs estão em outro lote', async () => {
  const { db, where, now, scans, financialBatches, fullPages } = setupRanking();
  const result = await paginaClientesPorScore(42, where, { page: 1, pageSize: 2, order: 'desc' }, now, db);
  assert.deepEqual(result.map(row => [row.id, row.score.valor]), [[502, 100], [505, 100]]);
  assert.deepEqual(scans, [500, 500]);
  assert.deepEqual(financialBatches.map(ids => ids.length), [500, 5]);
  assert.deepEqual(fullPages, [[502, 505]], 'somente a página final carrega cadastros completos');
});

test('score crescente põe o menor primeiro e mantém empate estável nas páginas seguintes', async () => {
  const { db, where, now } = setupRanking();
  const first = await paginaClientesPorScore(42, where, { page: 1, pageSize: 2, order: 'asc' }, now, db);
  const next = await paginaClientesPorScore(42, where, { page: 2, pageSize: 2, order: 'asc' }, now, db);
  assert.deepEqual(first.map(row => row.id), [1, 2]);
  assert.deepEqual(next.map(row => row.id), [3, 4]);
  assert.ok(first[0].score.valor < first[1].score.valor);
  assert.equal(first[1].score.faixa, 'SEM_HISTORICO');
});

test('ranking respeita busca, status, tipo e conta antes de paginar', async () => {
  const { db, where, now } = setupRanking();
  const result = await paginaClientesPorScore(42, where, { page: 1, pageSize: 100, order: 'desc' }, now, db);
  assert.equal(result.length, 100);
  assert.ok(result.every(row => row.contaId === 42 && row.status === 'ATIVO' && row.tipo === 'CLIENTE' && row.nome.includes('Cliente')));
  assert.ok(result.every(row => row.id < 900));
});

test('busca vazia e página fora do intervalo não consultam cadastros completos', async () => {
  const { db, where, now, fullPages, financialBatches } = setupRanking();
  assert.deepEqual(await paginaClientesPorScore(42, { ...where, nome: { contains: 'Inexistente' } }, { page: 1, pageSize: 10, order: 'desc' }, now, db), []);
  assert.equal(financialBatches.length, 0);
  assert.deepEqual(await paginaClientesPorScore(42, where, { page: 99, pageSize: 10, order: 'desc' }, now, db), []);
  assert.equal(fullPages.length, 0);
});
