import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Request, Response } from 'express';

let permitido = true;
let query: any;
let resumoCalls = 0;
const composicao = { base: 'SALDO_OPERACIONAL_ATUAL', referencia: '2026-12-22', saldoAtualCentavos: 10000, contas: [{ id: 7, nome: 'Banco', saldoAtualCentavos: 10000 }] };
const saved = new Map<string, NodeModule | undefined>();
function stub(path: string, exports: unknown) {
  const id = require.resolve(path); saved.set(id, require.cache[id]);
  require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
}
let grafico: typeof import('./graficos')['graficoSaldoMensal'];
let totais: typeof import('./relatorios')['getLancamentosTotaisGerais'];
before(() => {
  stub('../../utils/prisma', { prisma: { parcelaFinanceiro: { findMany: async (args: any) => {
    query = args;
    return [{ pago: true, valor: '100', valorPago: '90.10', vencimento: new Date('2026-12-20T03:00:00Z'), lancamento: { tipo: 'RECEITA' } }];
  } } } });
  stub('../../helpers/userPermission', { hasPermission: async () => permitido });
  stub('../../services/financeiro/saldoOperacionalService', { resumoSaldoOperacional: async (_db: unknown, contaId: number, _periodo: unknown, _agora: Date, incluir: boolean) => {
    assert.equal(contaId, 23); resumoCalls++;
    return { receitas: 150, despesas: 50, saldo: 100, saldoPrevistoMes: 125, fimMes: new Date('2027-01-01T02:59:59.999Z'), composicaoSaldo: incluir ? composicao : undefined };
  } });
  grafico = require('./graficos').graficoSaldoMensal;
  totais = require('./relatorios').getLancamentosTotaisGerais;
});
after(() => { for (const [id, original] of saved) { if (original) require.cache[id] = original; else delete require.cache[id]; } });
beforeEach(() => { permitido = true; query = undefined; resumoCalls = 0; });
async function call(handler: typeof grafico, query: Record<string, unknown>) {
  let status = 200, body: any;
  const res = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; return this; } } as Response;
  await handler({ customData: { contaId: 23, userId: 8 }, query } as unknown as Request, res);
  return { status, body };
}
test('detalhamento mensal amplia somente a consulta comparativa e preserva base, tenant e exclusões', async () => {
  const result = await call(grafico, { inicio: '2026-12-01', fim: '2026-12-31', detalhar: 'true' });
  assert.equal(result.body.analise.total.saldo, 90.1);
  assert.equal(result.body.analise.comparacao.meses.length, 1);
  assert.equal(query.where.vencimento.gte.toISOString(), '2026-11-01T03:00:00.000Z');
  assert.deepEqual(query.where.lancamento, { contaId: 23, ignorado: false });
  assert.equal(query.where.pago, true);
  assert.equal(query.where.ignorado, false);
  assert.equal(query.where.OR[0].ContaFinanceira.is.ignorarNosCalculos, false);
  assert.deepEqual(query.where.NOT.lancamento.origemSistema.in, ['CARTAO', 'CAIXINHA']);
});
test('gráfico legado continua somente com labels/datasets e consulta apenas o intervalo selecionado', async () => {
  const result = await call(grafico, { inicio: '2026-12-01', fim: '2026-12-31' });
  assert.equal(result.body.analise, undefined);
  assert.deepEqual(result.body.datasets[0].data, [90.1]);
  assert.equal(query.where.vencimento.gte.toISOString(), '2026-12-01T03:00:00.000Z');
});
test('composição é opt-in, usa o mesmo saldo consolidado e mantém o contrato legado', async () => {
  const detalhado = await call(totais, { composicao: 'true' });
  assert.equal(detalhado.status, 200);
  assert.deepEqual(detalhado.body.composicaoSaldo, composicao);
  assert.equal(detalhado.body.saldo.replace(/\s+/g, ' '), 'R$ 100,00');
  const legado = await call(totais, {});
  assert.equal(legado.body.composicaoSaldo, undefined);
});
test('sem permissão, composição não consulta os saldos e gráfico mantém a resposta vazia existente', async () => {
  permitido = false;
  assert.equal((await call(totais, { composicao: 'true' })).status, 403);
  assert.equal(resumoCalls, 0);
  assert.deepEqual((await call(grafico, { detalhar: 'true' })).body.labels, []);
  assert.equal(query, undefined);
});
