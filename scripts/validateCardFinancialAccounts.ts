import assert from 'node:assert/strict'
import { pagarParcelaCartao, estornarParcelaCartao } from '../app/services/financeiro/cartaoParcelaPagamentoService'
import { startOfDay } from '../app/helpers/financialDate'
import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '../generated/client'
import { prisma } from '../app/utils/prisma'
import { financialDateKey } from '../app/helpers/financialDate'
import { criarLancamentoFinanceiro } from '../app/services/financeiro/lancamentoService'
import { PlanejamentoFinanceiroService } from '../app/services/financeiro/planejamentoService'
import { cartaoSchema } from '../app/services/financeiro/planejamentoSchemas'
import { parcelaDaContaFinanceira, parcelaDeContaContabilizada, parcelaDeContaOperacional } from '../app/services/financeiro/contaFinanceiraCalculosPolicy'
import { resumoSaldoOperacional } from '../app/services/financeiro/saldoOperacionalService'

// Testa SQL e serviços reais numa única transação, revertida inclusive no sucesso.
// Não envia notificações nem chama gateways ou agentes externos.
async function main() {
  assert.equal(process.env.FINANCEIRO_QA_CARTAO, '1', 'Opt-in: FINANCEIRO_QA_CARTAO=1')
  const tag = `cartao-conta-qa-${randomUUID()}`
  const rollback = new Error('ROLLBACK_QA_SUCCESS')
  let contaId: number | undefined
  try {
    await prisma.$transaction(async tx => {
      const tenant = await tx.contas.create({ data: { nome: tag, email: `${tag}@example.invalid`, asaasCustomerId: tag, status: 'INATIVO', valor: 0, data: new Date() } })
      contaId = tenant.id
      const banco = await tx.contasFinanceiro.create({ data: { contaId, nome: 'Conta da compra QA', saldoInicial: 1000 } })
      const pagamento = await tx.contasFinanceiro.create({ data: { contaId, nome: 'Conta do pagamento QA', saldoInicial: 500 } })
      const categoria = await tx.categoriaFinanceiro.create({ data: { contaId, nome: 'Compras QA' } })
      const db = new Proxy(tx, { get(target, key) { return key === '$transaction' ? (fn: (client: typeof tx) => unknown) => fn(tx) : Reflect.get(target, key) } }) as unknown as PrismaClient
      const service = new PlanejamentoFinanceiroService(db)
      const card = await service.salvarCartao(contaId, cartaoSchema.parse({ nome: 'Cartão QA', diaFechamento: 28, diaVencimento: 5, contaPagamentoId: pagamento.id }))
      const payload = { descricao: 'Compra única QA', tipo: 'DESPESA' as const, formaPagamento: 'CREDITO' as const, valorTotal: 100, parcelas: 1, categoriaId: categoria.id, contasFinanceiroId: banco.id, dataLancamento: financialDateKey(new Date()) }
      await assert.rejects(criarLancamentoFinanceiro(tx, contaId, { ...payload, contasFinanceiroId: null }, { skipNotification: true }), /conta financeira/)
      await assert.rejects(criarLancamentoFinanceiro(tx, contaId, { ...payload, contasFinanceiroId: card.contaControleId }, { skipNotification: true }), /Conta financeira invalida/)
      const created = await criarLancamentoFinanceiro(tx, contaId, payload, { skipNotification: true })
      const original = await tx.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: created.id } })
      await service.vincular(contaId, card.id, created.id)
      assert.equal((await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: original.id } })).contaFinanceira, banco.id)
      await service.desvincular(contaId, created.id)
      const unlinked = await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: original.id } })
      assert.equal(unlinked.contaFinanceira, banco.id)
      assert.equal(unlinked.vencimento.toISOString(), original.vencimento.toISOString())
      await service.vincular(contaId, card.id, created.id)
      const link = await tx.cartaoParcela.findUniqueOrThrow({ where: { parcelaId: original.id } })
      const input = { chaveOperacao: randomUUID(), data: financialDateKey(new Date()), contaFinanceiraId: pagamento.id, efetivarLancamentos: true }
      await service.pagarFatura(contaId, link.faturaId, input)
      assert.equal((await service.pagarFatura(contaId, link.faturaId, input)).jaPaga, true)
      const entry = await tx.lancamentoFinanceiro.findUniqueOrThrow({ where: { id: created.id }, include: { parcelas: true } })
      assert.equal(entry.contasFinanceiroId, banco.id)
      assert.equal(entry.parcelas[0].contaFinanceira, banco.id)
      assert.equal(entry.parcelas[0].pago, true)
      assert.equal((await tx.faturaCartao.findUniqueOrThrow({ where: { id: link.faturaId } })).contaPagamentoId, pagamento.id)
      const cash = await resumoSaldoOperacional(db, contaId)
      assert.equal(cash.saldo.toNumber(), 1400)
      const operacionais = await tx.parcelaFinanceiro.findMany({ where: { ...parcelaDeContaOperacional, pago: true, lancamento: { contaId } } })
      assert.equal(operacionais.length, 1)
      assert.equal(operacionais[0].contaFinanceira, pagamento.id)
      const report = await tx.parcelaFinanceiro.findMany({ where: { AND: [parcelaDeContaContabilizada, parcelaDaContaFinanceira(banco.id)], lancamento: { contaId, tipo: 'DESPESA' } } })
      assert.equal(report.length, 1)
      assert.equal(report[0].id, original.id)
      assert.equal(report[0].valor.toNumber(), 100)
      const paymentReport = await tx.parcelaFinanceiro.count({ where: { AND: [parcelaDeContaContabilizada, parcelaDaContaFinanceira(pagamento.id)], lancamento: { contaId } } })
      assert.equal(paymentReport, 0) // Transferência da fatura não é outra compra.
      // Segunda compra no mesmo ciclo: pagamento individual menor que a parcela.
      // Usamos outro cartão para separar a fatura já quitada acima.
      const card2 = await service.salvarCartao(contaId, cartaoSchema.parse({ nome: 'Cartão parcial QA', diaFechamento: 28, diaVencimento: 5, contaPagamentoId: pagamento.id }))
      const compra = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Compra parcial QA', valorTotal: 200 }, { skipNotification: true })
      await service.vincular(contaId, card2.id, compra.id)
      const piece = await tx.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: compra.id } })
      const vinculo = await tx.cartaoParcela.findUniqueOrThrow({ where: { parcelaId: piece.id } })
      const pagar = (parcelaId: number, valor: number) => pagarParcelaCartao(tx, contaId!, parcelaId, { valor, data: startOfDay(financialDateKey(new Date())), contaPagamento: pagamento.id, metodoPagamento: 'PIX' })
      await assert.rejects(pagar(piece.id, 201), /maior/)
      await pagar(piece.id, 60)
      await assert.rejects(pagar(piece.id, 60), /já foi paga/)
      let fatura = await service.detalheFatura(contaId, vinculo.faturaId)
      assert.equal(fatura.valor, 200)
      assert.equal(fatura.valorPago, 60)
      assert.equal(fatura.saldoDevedor, 140)
      assert.equal(fatura.parcelas.length, 2)
      const saldo = fatura.parcelas.find(p => !p.pago)!
      const saldoReal = await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: saldo.parcelaId } })
      assert.equal(saldoReal.contaFinanceira, banco.id)
      assert.equal(financialDateKey(saldoReal.vencimento), fatura.vencimento)
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), 1340)
      assert.equal((await service.cartoes(contaId)).find(c => c.id === card2.id)!.utilizado, 140)
      // Estorno devolve o dinheiro e reabre o saldo sem trocar a conta da compra.
      await estornarParcelaCartao(tx, contaId, piece.id)
      assert.equal((await service.detalheFatura(contaId, vinculo.faturaId)).saldoDevedor, 200)
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), 1400)
      await pagar(piece.id, 60)
      await pagar(saldo.parcelaId, 140)
      assert.equal((await service.detalheFatura(contaId, vinculo.faturaId)).paga, true)
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), 1200)
      await estornarParcelaCartao(tx, contaId, saldo.parcelaId)
      assert.equal((await service.detalheFatura(contaId, vinculo.faturaId)).paga, false)
      assert.equal((await service.detalheFatura(contaId, vinculo.faturaId)).saldoDevedor, 140)
      await service.pagarFatura(contaId, vinculo.faturaId, { ...input, chaveOperacao: randomUUID(), efetivarLancamentos: false })
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), 1200)
      await pagar(saldo.parcelaId, 140) // baixa administrativa: fatura já paga
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), 1200)
      await assert.rejects(estornarParcelaCartao(tx, contaId, piece.id), /consolidado/)
      const rows = await tx.parcelaFinanceiro.findMany({ where: { lancamentoId: compra.id } })
      assert.ok(rows.every(p => p.contaFinanceira === banco.id))
      assert.equal(rows.reduce((total, p) => total + p.valor.toNumber(), 0), 200)
      const despesas = await tx.parcelaFinanceiro.findMany({ where: { AND: [parcelaDeContaContabilizada, parcelaDaContaFinanceira(banco.id)], lancamento: { contaId, tipo: 'DESPESA' } } })
      assert.equal(despesas.reduce((total, p) => total + p.valor.toNumber(), 0), 300, 'Compras contabilizadas uma vez, sem transferências ou estornos técnicos.')
      const historico = await service.faturas(contaId, card2.id)
      assert.equal(historico.items[0].valorPago, 200)
      assert.equal(historico.items[0].saldoDevedor, 0)
      throw rollback
    }, { timeout: 60000, maxWait: 5000 })
  } catch (error) {
    if (error !== rollback) throw error
  } finally {
    if (contaId) assert.equal(await prisma.contas.count({ where: { id: contaId } }), 0, 'A transação de QA deve ser revertida.')
    await prisma.$disconnect()
  }
  console.log(JSON.stringify({ syntheticOnly: true, contaPreservada: true, cartaoOpcional: true, pagamentoSemDuplicidade: true, relatorioSemDuplicidade: true, pagamentoIndividual: true, pagamentoParcial: true, estorno: true, faturaSomenteRestante: true, rollbackComplete: true }))
}
main().then(() => process.exit(0), error => { console.error(error.message); process.exit(1) })
