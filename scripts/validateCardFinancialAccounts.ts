import assert from 'node:assert/strict'
import Decimal from 'decimal.js'
import { pagarParcelaCartao, estornarParcelaCartao } from '../app/services/financeiro/cartaoParcelaPagamentoService'
import { startOfDay } from '../app/helpers/financialDate'
import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '../generated/client'
import { prisma } from '../app/utils/prisma'
import { financialDateKey } from '../app/helpers/financialDate'
import { criarLancamentoFinanceiro } from '../app/services/financeiro/lancamentoService'
import { PlanejamentoFinanceiroService, vincularLancamentoCartao, criarMovimentacaoPlanejamento, validarLimiteCartao } from '../app/services/financeiro/planejamentoService'
import { somarMes } from '../app/services/financeiro/planejamentoPolicy'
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
      const card = await service.salvarCartao(contaId, cartaoSchema.parse({ limite: 100000, nome: 'Cartão QA', diaFechamento: 28, diaVencimento: 5, contaPagamentoId: pagamento.id }))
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
      assert.equal(entry.parcelas[0].contaFinanceira, pagamento.id)
      assert.equal(entry.parcelas[0].pago, true)
      assert.equal((await tx.faturaCartao.findUniqueOrThrow({ where: { id: link.faturaId } })).contaPagamentoId, pagamento.id)
      const cash = await resumoSaldoOperacional(db, contaId)
      assert.equal(cash.saldo.toNumber(), 1400)
      const operacionais = await tx.parcelaFinanceiro.findMany({ where: { ...parcelaDeContaOperacional, pago: true, lancamento: { contaId } } })
      assert.equal(operacionais.length, 1)
      assert.equal(operacionais[0].contaFinanceira, pagamento.id)
      const report = await tx.parcelaFinanceiro.findMany({ where: { AND: [parcelaDeContaContabilizada, parcelaDaContaFinanceira(pagamento.id)], lancamento: { contaId, tipo: 'DESPESA' } } })
      assert.equal(report.length, 1)
      assert.equal(report[0].id, original.id)
      assert.equal(report[0].valor.toNumber(), 100)
      const paymentReport = await tx.parcelaFinanceiro.count({ where: { AND: [parcelaDeContaContabilizada, parcelaDaContaFinanceira(pagamento.id)], lancamento: { contaId } } })
      assert.equal(paymentReport, 1) // A própria compra é a única saída da conta de pagamento.
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId, origemSistema: "CARTAO" } }), 0)
      // Segunda compra no mesmo ciclo: pagamento individual menor que a parcela.
      // Usamos outro cartão para separar a fatura já quitada acima.
      const card2 = await service.salvarCartao(contaId, cartaoSchema.parse({ limite: 100000, nome: 'Cartão parcial QA', diaFechamento: 28, diaVencimento: 5, contaPagamentoId: pagamento.id }))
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
      await assert.rejects(pagar(saldo.parcelaId, 140), /já foi paga/)
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), 1200)
      await estornarParcelaCartao(tx, contaId, piece.id)
      assert.equal((await service.detalheFatura(contaId, vinculo.faturaId)).saldoDevedor, 60)
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), 1260)
      await service.pagarFatura(contaId, vinculo.faturaId, { ...input, chaveOperacao: randomUUID() })
      const rows = await tx.parcelaFinanceiro.findMany({ where: { lancamentoId: compra.id } })
      assert.ok(rows.every(p => p.contaFinanceira === pagamento.id))
      assert.equal(rows.reduce((total, p) => total + p.valor.toNumber(), 0), 200)
      const despesas = await tx.parcelaFinanceiro.findMany({ where: { AND: [parcelaDeContaContabilizada, parcelaDaContaFinanceira(pagamento.id)], lancamento: { contaId, tipo: 'DESPESA' } } })
      assert.equal(despesas.reduce((total, p) => total + p.valor.toNumber(), 0), 300, 'Compras contabilizadas uma vez, sem transferências ou estornos técnicos.')
      const historico = await service.faturas(contaId, card2.id)
      assert.equal(historico.items[0].valorPago, 200)
      assert.equal(historico.items[0].saldoDevedor, 0)
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId, origemSistema: 'CARTAO' } }), 0, 'Nenhum pagamento pode criar lançamentos técnicos.')
      // Vincula parcelamento existente com a primeira parcela já paga.
      const cardExistente = await service.salvarCartao(contaId, cartaoSchema.parse({ limite: 100000, nome: 'Parcelado existente QA', diaFechamento: 1, diaVencimento: 8 }))
      const existente = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Parcelamento com histórico', dataLancamento: '2026-11-04', valorTotal: 300, tipoLancamentoModo: 'PARCELADO', parcelas: 3 }, { skipNotification: true })
      const partes = await tx.parcelaFinanceiro.findMany({ where: { lancamentoId: existente.id }, orderBy: { numero: 'asc' } })
      await tx.parcelaFinanceiro.update({ where: { id: partes[0].id }, data: { pago: true, valorPago: partes[0].valor, dataPagamento: startOfDay('2026-11-04'), formaPagamento: 'PIX' } })
      const pagaAntes = await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: partes[0].id } })
      const totalLancamentos = await tx.lancamentoFinanceiro.count({ where: { contaId } })
      await service.vincular(contaId, cardExistente.id, existente.id)
      await service.vincular(contaId, cardExistente.id, existente.id)
      const faturasExistentes = await service.faturas(contaId, cardExistente.id)
      assert.deepEqual(faturasExistentes.items.map(f => [f.referencia, f.valor]), [['2026-12', 100], ['2027-01', 100]])
      assert.equal(await tx.cartaoParcela.count({ where: { parcelaId: partes[0].id } }), 0)
      assert.equal((await service.vinculoLancamento(contaId, existente.id)).podeDesvincular, true)
      await service.recalcularVinculo(contaId, existente.id)
      assert.deepEqual(await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: partes[0].id } }), pagaAntes)
      const ultimaPendente = await tx.cartaoParcela.findUniqueOrThrow({ where: { parcelaId: partes[1].id } })
      await service.pagarFatura(contaId, ultimaPendente.faturaId, { ...input, chaveOperacao: randomUUID() })
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId } }), totalLancamentos)
      assert.deepEqual(await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: partes[0].id } }), pagaAntes)
      assert.equal((await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: partes[1].id } })).pago, true)
      assert.equal((await tx.parcelaFinanceiro.findUniqueOrThrow({ where: { id: partes[2].id } })).pago, false)
      // Fatura nova respeita a configuração que bloqueia transferências: pagar não é transferir.
      await tx.parametrosConta.create({ data: { contaId, permitirTransferenciaContaFinanceira: false } })
      const ultimaFatura = await tx.cartaoParcela.findUniqueOrThrow({ where: { parcelaId: partes[2].id } })
      await service.pagarFatura(contaId, ultimaFatura.faturaId, { ...input, chaveOperacao: randomUUID() })
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId } }), totalLancamentos)
      // Regressão informada: 04/12 não pode começar na fatura de 08/02.
      const cardDates = await service.salvarCartao(contaId, cartaoSchema.parse({ limite: 2000, nome: 'Cartão datas QA', diaFechamento: 1, diaVencimento: 8 }))
      const antiga = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Despesa já cadastrada em 04/12', dataLancamento: '2026-12-04', valorTotal: 300, tipoLancamentoModo: 'PARCELADO', parcelas: 3 }, { skipNotification: true })
      await service.vincular(contaId, cardDates.id, antiga.id)
      const meses = await service.faturas(contaId, cardDates.id)
      assert.deepEqual(meses.items.map(f => f.referencia), ['2026-12', '2027-01', '2027-02'])
      assert.deepEqual(meses.items.map(f => f.vencimento), ['2026-12-08', '2027-01-08', '2027-02-08'])
      const primeira = await service.detalheFatura(contaId, meses.items[0].id)
      assert.equal(primeira.fechamento, '2026-12-01')
      assert.equal(primeira.vencimento, '2026-12-08')
      assert.equal(primeira.parcelas[0].categoria, 'Compras QA')
      assert.equal(primeira.parcelas[0].dataLancamento, '2026-12-04')
      assert.equal(primeira.parcelas[0].totalParcelas, 3)
      assert.equal(primeira.cartao.utilizado, 300)
      assert.equal(primeira.cartao.disponivel, 1700)
      assert.deepEqual(primeira.historico, [])
      const adicional = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Outra despesa no mesmo ciclo', dataLancamento: '2026-12-04' }, { skipNotification: true })
      await service.vincular(contaId, cardDates.id, adicional.id)
      const parcelaAdicional = await tx.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: adicional.id } })
      assert.equal(financialDateKey(parcelaAdicional.vencimento), '2026-12-08')
      const nova = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Compra nova de 04/12', dataLancamento: '2026-12-04' }, { skipNotification: true })
      await vincularLancamentoCartao(tx, contaId, cardDates.id, nova.id, { dataCompra: nova.lancamento.dataLancamento })
      const novaParcela = await tx.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: nova.id }, include: { cartaoVinculo: { include: { fatura: true } } } })
      assert.equal(novaParcela.cartaoVinculo!.fatura.referencia, '2027-01')
      const historyPaid = await service.detalheFatura(contaId, link.faturaId)
      assert.equal(historyPaid.historico.length, 1)
      assert.equal(historyPaid.historico[0].valor, 100)
      const legada = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Vínculo legado deslocado', dataLancamento: '2026-12-04' }, { skipNotification: true })
      await vincularLancamentoCartao(tx, contaId, cardDates.id, legada.id, { dataCompra: startOfDay('2027-01-04') })
      let legacyPiece = await tx.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: legada.id }, include: { cartaoVinculo: { include: { fatura: true } } } })
      assert.equal(legacyPiece.cartaoVinculo!.fatura.referencia, '2027-02')
      const totalBefore = (await service.cartoes(contaId)).find(c => c.id === cardDates.id)!.utilizado
      await service.recalcularVinculo(contaId, legada.id)
      legacyPiece = await tx.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: legada.id }, include: { cartaoVinculo: { include: { fatura: true } } } })
      assert.equal(legacyPiece.cartaoVinculo!.fatura.referencia, '2026-12')
      assert.equal(financialDateKey(legacyPiece.vencimento), '2026-12-08')
      assert.equal(legacyPiece.contaFinanceira, banco.id)
      assert.equal((await service.cartoes(contaId)).find(c => c.id === cardDates.id)!.utilizado, totalBefore)
      await service.recalcularVinculo(contaId, legada.id)
      assert.equal((await service.cartoes(contaId)).find(c => c.id === cardDates.id)!.utilizado, totalBefore)
      await assert.rejects(service.recalcularVinculo(contaId, created.id), /fatura paga/)
      // Compatibilidade com faturas pagas antes desta correção: baixa administrativa
      // não deve contabilizar novamente o dinheiro já registrado pelo fluxo antigo.
      const cardLegado = await service.salvarCartao(contaId, cartaoSchema.parse({ limite: 100000, nome: 'Histórico legado QA', diaFechamento: 1, diaVencimento: 8 }))
      const compraLegada = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Compra com pagamento legado' }, { skipNotification: true })
      await service.vincular(contaId, cardLegado.id, compraLegada.id)
      const parteLegada = await tx.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: compraLegada.id }, include: { cartaoVinculo: true } })
      const saldoAntesLegado = (await resumoSaldoOperacional(db, contaId)).saldo.toNumber()
      const dataLegado = startOfDay(financialDateKey(new Date()))
      // Fixtures que reproduzem o histórico. O fluxo atual não chama este helper.
      const saidaLegada = await criarMovimentacaoPlanejamento(tx, contaId, pagamento.id, 'DESPESA', new Decimal(100), dataLegado, 'Fixture pagamento legado', 'CARTAO', categoria.id)
      await criarMovimentacaoPlanejamento(tx, contaId, cardLegado.contaControleId, 'RECEITA', new Decimal(100), dataLegado, 'Fixture contrapartida legada', 'CARTAO', categoria.id)
      await tx.faturaCartao.update({ where: { id: parteLegada.cartaoVinculo!.faturaId }, data: { paga: true, pagaEm: dataLegado, pagamentoId: saidaLegada.id, contaPagamentoId: pagamento.id } })
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), saldoAntesLegado - 100)
      await service.efetivarFatura(contaId, parteLegada.cartaoVinculo!.faturaId)
      assert.equal((await resumoSaldoOperacional(db, contaId)).saldo.toNumber(), saldoAntesLegado - 100)
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId, origemSistema: 'CARTAO' } }), 2, 'Somente as duas fixtures legadas existem.')
      // Regressão: parcelamento antigo com parcelas pagas e a primeira pendente
      // caindo numa fatura já quitada. Não reabre nem modifica aquela fatura.
      const quitadaAntes = await tx.faturaCartao.findUniqueOrThrow({ where: { id: link.faturaId } })
      const anterior = `${somarMes(quitadaAntes.referencia, -2)}-04`
      const retroativa = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Internet antiga com parcelas pendentes', dataLancamento: anterior, valorTotal: 400, tipoLancamentoModo: 'PARCELADO', parcelas: 4 }, { skipNotification: true })
      const retroParcelas = await tx.parcelaFinanceiro.findMany({ where: { lancamentoId: retroativa.id }, orderBy: { numero: 'asc' } })
      for (const p of retroParcelas.slice(0, 2)) await tx.parcelaFinanceiro.update({ where: { id: p.id }, data: { pago: true, valorPago: p.valor, dataPagamento: p.vencimento } })
      const historicoAntes = await tx.parcelaFinanceiro.findMany({ where: { id: { in: retroParcelas.slice(0, 2).map(p => p.id) } }, orderBy: { numero: 'asc' } })
      const totalAntesVinculo = await tx.lancamentoFinanceiro.count({ where: { contaId } })
      await service.vincular(contaId, card.id, retroativa.id)
      await service.vincular(contaId, card.id, retroativa.id)
      const vinculadas = await tx.cartaoParcela.findMany({ where: { parcela: { lancamentoId: retroativa.id } }, include: { parcela: true, fatura: true }, orderBy: { parcela: { numero: 'asc' } } })
      assert.deepEqual(vinculadas.map(v => v.fatura.referencia), [somarMes(quitadaAntes.referencia, 1), somarMes(quitadaAntes.referencia, 2)])
      assert.deepEqual(vinculadas.map(v => v.parcela.numero), [3, 4])
      assert.ok(vinculadas.every(v => !v.parcela.pago && v.parcela.valor.toNumber() === 100))
      assert.deepEqual(await tx.faturaCartao.findUniqueOrThrow({ where: { id: link.faturaId } }), quitadaAntes)
      assert.deepEqual(await tx.parcelaFinanceiro.findMany({ where: { id: { in: retroParcelas.slice(0, 2).map(p => p.id) } }, orderBy: { numero: 'asc' } }), historicoAntes)
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId } }), totalAntesVinculo)
      await service.recalcularVinculo(contaId, retroativa.id)
      assert.deepEqual(await tx.faturaCartao.findUniqueOrThrow({ where: { id: link.faturaId } }), quitadaAntes)
      await service.desvincular(contaId, retroativa.id)
      const restauradas = await tx.parcelaFinanceiro.findMany({ where: { id: { in: retroParcelas.slice(2).map(p => p.id) } }, orderBy: { numero: 'asc' } })
      assert.deepEqual(restauradas.map(p => p.vencimento), retroParcelas.slice(2).map(p => p.vencimento))
      // Limite: avisa antes de vincular; somente a confirmação permite exceder.
      const cardLimite = await service.salvarCartao(contaId, cartaoSchema.parse({ nome: 'Limite QA', limite: 150, diaFechamento: 1, diaVencimento: 8 }))
      const comLimite = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Parcelada acima do limite', valorTotal: 300, parcelas: 3, tipoLancamentoModo: 'PARCELADO' }, { skipNotification: true })
      const partesLimite = await tx.parcelaFinanceiro.findMany({ where: { lancamentoId: comLimite.id }, orderBy: { numero: 'asc' } })
      await tx.parcelaFinanceiro.update({ where: { id: partesLimite[0].id }, data: { pago: true, valorPago: partesLimite[0].valor, dataPagamento: startOfDay(input.data) } })
      let confirmacao = ''
      await assert.rejects(service.vincular(contaId, cardLimite.id, comLimite.id), (e: any) => {
        assert.equal(e.code, 'CARTAO_LIMITE_EXCEDIDO')
        assert.equal(e.details.valorDespesa, 200)
        assert.equal(e.details.excedente, 50)
        confirmacao = e.details.confirmacao
        return true
      })
      assert.equal(await tx.cartaoParcela.count({ where: { parcela: { lancamentoId: comLimite.id } } }), 0)
      assert.equal(await tx.faturaCartao.count({ where: { cartaoId: cardLimite.id } }), 0)
      await tx.cartaoCredito.update({ where: { id: cardLimite.id }, data: { limite: 160 } })
      let atual = ''
      await assert.rejects(service.vincular(contaId, cardLimite.id, comLimite.id, confirmacao), (e: any) => {
        assert.equal(e.details.excedente, 40)
        assert.notEqual(e.details.confirmacao, confirmacao)
        atual = e.details.confirmacao
        return true
      })
      await service.vincular(contaId, cardLimite.id, comLimite.id, atual)
      await service.vincular(contaId, cardLimite.id, comLimite.id, atual)
      assert.equal(await tx.cartaoParcela.count({ where: { parcela: { lancamentoId: comLimite.id } } }), 2)
      const antesNova = await tx.lancamentoFinanceiro.count({ where: { contaId } })
      let avisoNova = ''
      await assert.rejects(validarLimiteCartao(tx, contaId, cardLimite.id, 10), (e: any) => {
        assert.equal(e.details.utilizado, 200)
        assert.equal(e.details.disponivel, 0)
        assert.equal(e.details.totalFaturasPendentes, 2)
        avisoNova = e.details.confirmacao
        return true
      })
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId } }), antesNova)
      await validarLimiteCartao(tx, contaId, cardLimite.id, 10, avisoNova)
      const novaConfirmada = await criarLancamentoFinanceiro(tx, contaId, { ...payload, descricao: 'Confirmada acima do limite', valorTotal: 10 }, { skipNotification: true })
      await vincularLancamentoCartao(tx, contaId, cardLimite.id, novaConfirmada.id, { dataCompra: novaConfirmada.lancamento.dataLancamento, confirmacaoLimiteCartao: avisoNova })
      assert.equal((await service.cartoes(contaId)).find(c => c.id === cardLimite.id)!.utilizado, 210)
      assert.equal(await tx.lancamentoFinanceiro.count({ where: { contaId } }), antesNova + 1)
      throw rollback
    }, { timeout: 60000, maxWait: 5000 })
  } catch (error) {
    if (error !== rollback) throw error
  } finally {
    if (contaId) assert.equal(await prisma.contas.count({ where: { id: contaId } }), 0, 'A transação de QA deve ser revertida.')
    await prisma.$disconnect()
  }
  console.log(JSON.stringify({ syntheticOnly: true, contaPreservada: true, cartaoOpcional: true, pagamentoSemDuplicidade: true, relatorioSemDuplicidade: true, pagamentoIndividual: true, pagamentoParcial: true, estorno: true, faturaSomenteRestante: true, parcelamentoExistentePagoPreservado: true, semNovosLancamentos: true, saldoLegadoPreservado: true, vinculoAposFaturaPaga: true, confirmacaoLimite: true, cancelamentoSemVinculo: true, confirmacaoDesatualizadaRecusada: true, rollbackComplete: true }))
}
main().then(() => process.exit(0), error => { console.error(error.message); process.exit(1) })
