import { test } from 'node:test'
import assert from 'node:assert/strict'
import { avisoLimiteCartao } from './cartaoLimitePolicy'
const card = { id: 7, nome: 'Nubank', limite: 1000 }
const invoice = { id: 1, referencia: '2026-12', vencimento: new Date('2026-12-12T00:00:00Z'), paga: false, valor: 800, parcelas: [{ parcela: { valor: 300, pago: true } }, { parcela: { valor: 500, pago: false } }] }
test('saldo disponível desconta as baixas e libera despesas dentro do limite, inclusive no valor exato', () => {
  assert.equal(avisoLimiteCartao(10, card, 500, [invoice]), null)
  assert.equal(avisoLimiteCartao(10, card, 499.99, [invoice]), null)
})
test('aviso soma faturas abertas, mostra os vencidos e não inclui faturas quitadas', () => {
  const aviso = avisoLimiteCartao(10, card, 500.01, [invoice, { ...invoice, id: 2, paga: true }], '2026-12-14')!
  assert.equal(aviso.utilizado, 500)
  assert.equal(aviso.disponivel, 500)
  assert.equal(aviso.excedente, .01)
  assert.equal(aviso.totalFaturasPendentes, 1)
  assert.equal(aviso.faturasAtrasadas, 1)
  assert.equal(aviso.faturasPendentes[0].vencimento, '2026-12-12')
})
test('cartão sem limite cadastrado também solicita confirmação sem bloquear a continuidade', () => {
  const aviso = avisoLimiteCartao(10, { ...card, limite: 0 }, 100, [])!
  assert.equal(aviso.disponivel, 0)
  assert.equal(aviso.excedente, 100)
  assert.equal(aviso.totalFaturasPendentes, 0)
})
test('confirmação muda quando o limite, as faturas, o valor, a conta ou o cartão mudam', () => {
  const base = avisoLimiteCartao(10, card, 600, [invoice])!.confirmacao
  for (const token of [
    avisoLimiteCartao(10, { ...card, limite: 999 }, 600, [invoice])!.confirmacao,
    avisoLimiteCartao(10, card, 601, [invoice])!.confirmacao,
    avisoLimiteCartao(10, card, 600, [{ ...invoice, valor: 801 }])!.confirmacao,
    avisoLimiteCartao(11, card, 600, [invoice])!.confirmacao,
    avisoLimiteCartao(10, { ...card, id: 8 }, 600, [invoice])!.confirmacao,
  ]) assert.notEqual(token, base)
})
