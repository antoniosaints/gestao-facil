import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularScoreCliente, resumirFinanceiroCliente, type ParcelaCliente } from './clienteFinanceiroPolicy';

const agora = new Date('2026-12-21T20:00:00-03:00');
const parcela = (overrides: Partial<ParcelaCliente> = {}): ParcelaCliente => ({
  id: 1, valor: '100', valorPago: null, pago: false,
  vencimento: new Date('2026-12-25T03:00:00Z'), dataPagamento: null,
  lancamento: { tipo: 'RECEITA', descricao: 'Mensalidade' }, ...overrides,
});
const paga = (due: string, paid: string, id = 1) => parcela({ id, pago: true, valorPago: '100', vencimento: new Date(due), dataPagamento: new Date(paid) });

test('sem histórico é neutro, inclusive quando existem somente parcelas futuras ou despesas', () => {
  for (const data of [[], [parcela()], [parcela({ lancamento: { tipo: 'DESPESA' } })]]) {
    const score = calcularScoreCliente(data, agora);
    assert.equal(score.valor, 50);
    assert.equal(score.faixa, 'SEM_HISTORICO');
  }
});

test('pagamentos em dia atingem 100 e despesas não alteram o score', () => {
  const paid = paga('2026-12-10T03:00:00Z', '2026-12-10T20:00:00Z');
  const score = calcularScoreCliente([paid, parcela()], agora);
  assert.equal(score.valor, 100);
  assert.equal(score.pontualidade, 100);
  assert.equal(score.totalReceber, 100);
  assert.deepEqual(calcularScoreCliente([paid, parcela(), parcela({ lancamento: { tipo: 'DESPESA' }, vencimento: new Date('2020-01-01') })], agora), score);
});

test('dívida muito atrasada e atrasos recorrentes levam ao extremo inferior', () => {
  const data = [parcela({ vencimento: new Date('2026-09-01T03:00:00Z') }), paga('2026-10-01T03:00:00Z', '2026-10-10T03:00:00Z', 2), paga('2026-11-01T03:00:00Z', '2026-11-10T03:00:00Z', 3)];
  const score = calcularScoreCliente(data, agora);
  assert.equal(score.valor, 0);
  assert.equal(score.faixa, 'CRITICO');
  assert.equal(score.mesesComAtraso, 3);
  assert.equal(score.totalVencido, 100);
});

test('score considera proporção vencida, severidade e frequência de atrasos', () => {
  const paid = paga('2026-11-01T03:00:00Z', '2026-11-01T12:00:00Z');
  const late = parcela({ vencimento: new Date('2026-12-10T03:00:00Z') });
  const baseline = calcularScoreCliente([paid, late], agora);
  assert.ok(calcularScoreCliente([paid, late, parcela({ id: 3, valor: 900 })], agora).valor > baseline.valor);
  assert.ok(calcularScoreCliente([paid, parcela({ vencimento: new Date('2026-12-01T03:00:00Z') })], agora).valor < baseline.valor);
  const punctual = paga('2026-10-01T03:00:00Z', '2026-10-01T12:00:00Z', 4);
  const repeated = paga('2026-10-01T03:00:00Z', '2026-10-02T12:00:00Z', 4);
  assert.ok(calcularScoreCliente([paid, punctual, late], agora).valor > calcularScoreCliente([paid, repeated, late], agora).valor);
});

test('pagamentos antigos saem da avaliação, mas dívidas antigas continuam', () => {
  assert.equal(calcularScoreCliente([paga('2025-01-01', '2025-01-02')], agora).faixa, 'SEM_HISTORICO');
  const score = calcularScoreCliente([parcela({ vencimento: new Date('2020-01-01') })], agora);
  assert.equal(score.totalVencido, 100);
  assert.ok(score.valor < 40);
});

test('vencimento e pontualidade seguem o dia de Brasília, inclusive virada UTC', () => {
  const now = new Date('2026-12-22T02:00:00Z');
  const score = calcularScoreCliente([parcela({ vencimento: new Date('2026-12-21T03:00:00Z') })], now);
  assert.equal(score.totalVencido, 0);
  assert.equal(calcularScoreCliente([paga('2026-12-21T03:00:00Z', '2026-12-22T02:00:00Z')], now).pontualidade, 100);
});

test('resumo separa saldos, valores do mês, competência e caixa e mantém centavos', () => {
  const data = [
    parcela({ valor: '100.10', valorPago: '25' }),
    parcela({ id: 2, valor: 30.20, lancamento: { tipo: 'DESPESA' } }),
    paga('2026-11-10T03:00:00Z', '2026-12-05T03:00:00Z', 3),
    parcela({ id: 4, valor: 50, vencimento: new Date('2027-01-05T03:00:00Z') }),
    parcela({ id: 5, valor: 40, vencimento: new Date('2026-10-05T03:00:00Z') }),
  ];
  const result = resumirFinanceiroCliente(data, agora);
  assert.equal(result.pendenteReceber, 165.10);
  assert.equal(result.pendentePagar, 30.20);
  assert.deepEqual(result.mes, { referencia: '2026-12', receber: 75.10, pagar: 30.20 });
  assert.equal(result.evolucao.length, 6);
  assert.equal(result.evolucao[4].previstoReceber, 100);
  assert.equal(result.evolucao[5].recebido, 100);
  assert.equal(result.evolucao[5].previstoReceber, 100.10);
  assert.equal(result.proximosVencimentos[0].id, 5);
  assert.equal(result.proximosVencimentos[0].atrasada, true);
});

test('parcela quitada parcialmente seguida pelo saldo restante não duplica a dívida', () => {
  const data = [parcela({ valor: 100, valorPago: 40, pago: true }), parcela({ id: 2, valor: 60 })];
  assert.equal(resumirFinanceiroCliente(data, agora).pendenteReceber, 60);
  assert.equal(resumirFinanceiroCliente(data, agora).recebido, 40);
  assert.equal(resumirFinanceiroCliente(data, agora).evolucao[5].previstoReceber, 100);
  assert.equal(calcularScoreCliente(data, agora).totalReceber, 60);
});

test('ordena e limita os vencimentos sem modificar a lista de entrada', () => {
  const data = Array.from({ length: 9 }, (_, i) => parcela({ id: 9 - i }));
  assert.deepEqual(resumirFinanceiroCliente(data, agora).proximosVencimentos.map(p => p.id), [1, 2, 3, 4, 5]);
  assert.equal(data[0].id, 9);
});
