import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resumoPagamentoFatura } from './cartaoPagamentoPolicy'

test('fatura aberta mantém total nominal e desconta apenas pagamentos individuais registrados', () => {
  const resumo = resumoPagamentoFatura({ valor: '100.30', paga: false, parcelas: [
    { pagamentoIndividualId: 12, parcela: { valor: '40.10' } },
    { pagamentoIndividualId: null, parcela: { valor: '60.20' } },
  ] })
  assert.deepEqual(resumo, { valor: 100.3, valorPago: 40.1, saldoDevedor: 60.2 })
})
test('fatura paga considera também a quitação consolidada do restante', () => {
  assert.deepEqual(resumoPagamentoFatura({ valor: 100, paga: true, parcelas: [
    { pagamentoIndividualId: 1, parcela: { valor: 40 } },
    { parcela: { valor: 60 } },
  ] }), { valor: 100, valorPago: 100, saldoDevedor: 0 })
})
test('sem abatimentos o saldo a pagar é o total, inclusive faturas antigas', () => {
  assert.deepEqual(resumoPagamentoFatura({ valor: 100, paga: false, parcelas: [{ parcela: { valor: 100 } }] }), { valor: 100, valorPago: 0, saldoDevedor: 100 })
})

test('baixas das próprias parcelas abatem a fatura sem lançamentos de pagamento', () => {
  assert.deepEqual(resumoPagamentoFatura({ valor: '100.30', paga: false, parcelas: [
    { pagamentoIndividualId: null, parcela: { valor: '40.10', pago: true } },
    { pagamentoIndividualId: null, parcela: { valor: '60.20', pago: false } },
  ] }), { valor: 100.3, valorPago: 40.1, saldoDevedor: 60.2 })
})
