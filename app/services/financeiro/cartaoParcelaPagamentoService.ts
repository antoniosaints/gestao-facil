import Decimal from 'decimal.js'
import { MetodoPagamento, type Prisma } from '../../../generated/client'
import { gerarIdUnicoComMetaFinal } from '../../helpers/generateUUID'
import { registrarPagamentoSePendente } from './parcelaPagamentoService'
import { dinheiro, fail } from './planejamentoPolicy'
import { abatimentosIndividuais } from './cartaoPagamentoPolicy'
import { contaOperacional, categoriaPlanejamento, criarMovimentacaoPlanejamento, validarDataMovimentacaoPlanejamento } from './planejamentoService'
import { assertTransferAllowed } from './financeiroPolicyService'
type Db = Prisma.TransactionClient

async function bloquearVinculo(tx: Db, contaId: number, parcelaId: number) {
  const where = { parcelaId, fatura: { contaId }, parcela: { lancamento: { contaId } } }
  const info = await tx.cartaoParcela.findFirst({ where, include: { fatura: true } })
  if (!info) return null
  // Mesmo bloqueio usado ao vincular, pagar/desvincular a fatura e estornar.
  await tx.cartaoCredito.update({ where: { id: info.fatura.cartaoId, contaId }, data: { updatedAt: new Date() } })
  return tx.cartaoParcela.findFirst({ where, include: { fatura: { include: { cartao: true } }, parcela: { include: { lancamento: true } } } })
}

export async function pagarParcelaCartao(tx: Db, contaId: number, parcelaId: number, input: {
  valor: Decimal.Value; data: Date; contaPagamento: number; metodoPagamento: string
}) {
  const link = await bloquearVinculo(tx, contaId, parcelaId)
  if (!link) return null
  const { parcela, fatura } = link
  if (parcela.pago) fail('A parcela já foi paga. Recarregue os dados.', 409)
  if (parcela.ignorado || parcela.lancamento.ignorado) fail('Reative a parcela nos cálculos antes de pagar.')
  if (!Number.isFinite(input.data?.getTime())) fail('Informe uma data válida para o pagamento.')
  const valor = dinheiro(input.valor)
  if (valor.gt(parcela.valor)) fail('O pagamento não pode ser maior que o valor da parcela.')
  if (!Object.values(MetodoPagamento).includes(input.metodoPagamento as MetodoPagamento)) fail('Método de pagamento inválido.')
  // Fatura já paga: baixa administrativa do item, sem um novo débito de dinheiro.
  if (fatura.paga) {
    if (!valor.eq(parcela.valor) || !fatura.pagaEm) fail('A fatura já foi paga. Efetive a parcela pelo valor integral.')
    await registrarPagamentoSePendente(tx, parcelaId, { pago: true, valorPago: parcela.valor, dataPagamento: fatura.pagaEm, formaPagamento: 'CREDITO' })
    return { lancamentoId: parcela.lancamentoId, saldoCriado: false, somenteEfetivacao: true }
  }
  const source = await contaOperacional(tx, contaId, input.contaPagamento)
  if (!source) fail('Informe a conta de pagamento.')
  await validarDataMovimentacaoPlanejamento(tx, contaId, input.data)
  await assertTransferAllowed(contaId, tx)
  const restante = new Decimal(parcela.valor).minus(valor)
  await registrarPagamentoSePendente(tx, parcelaId, {
    pago: true, valorPago: valor, valor, dataPagamento: input.data, formaPagamento: 'CREDITO',
    // A conta da compra não é a conta de pagamento da fatura.
  })
  if (restante.gt(0)) {
    const ultima = await tx.parcelaFinanceiro.findFirst({ where: { lancamentoId: parcela.lancamentoId }, orderBy: [{ numero: 'desc' }, { id: 'desc' }], select: { numero: true } })
    const saldo = await tx.parcelaFinanceiro.create({ data: {
      Uid: gerarIdUnicoComMetaFinal('PAR'), lancamentoId: parcela.lancamentoId, numero: (ultima?.numero ?? 0) + 1,
      valor: restante, vencimento: fatura.vencimento, pago: false, contaFinanceira: parcela.contaFinanceira,
      formaPagamento: 'CREDITO', descricao: `Saldo parcial da parcela ${parcela.numero}`,
    } })
    await tx.cartaoParcela.create({ data: { faturaId: fatura.id, parcelaId: saldo.id, vencimentoOriginal: link.vencimentoOriginal, contaOriginalId: link.contaOriginalId } })
  }
  const categoria = await categoriaPlanejamento(tx, contaId, 'Transferência entre contas')
  const descricao = `Pagamento de parcela ${parcela.Uid} · ${fatura.cartao.nome} · ${fatura.referencia}`
  const saida = await criarMovimentacaoPlanejamento(tx, contaId, source.id, 'DESPESA', valor, input.data, descricao, 'CARTAO', categoria, input.metodoPagamento as MetodoPagamento)
  const entrada = await criarMovimentacaoPlanejamento(tx, contaId, fatura.cartao.contaControleId, 'RECEITA', valor, input.data, descricao, 'CARTAO', categoria, input.metodoPagamento as MetodoPagamento)
  await tx.cartaoParcela.update({ where: { id: link.id }, data: { pagamentoIndividualId: saida.id, contrapartidaIndividualId: entrada.id } })
  const itens = await tx.cartaoParcela.findMany({ where: { faturaId: fatura.id }, include: { parcela: true } })
  const total = itens.reduce((s, v) => s.plus(v.parcela.valor), new Decimal(0))
  if (!total.eq(fatura.valor)) fail('Os valores da fatura foram alterados. Recarregue os dados.', 409)
  if (abatimentosIndividuais(itens).eq(fatura.valor)) await tx.faturaCartao.update({ where: { id: fatura.id }, data: { paga: true, pagaEm: input.data, contaPagamentoId: source.id, pagamentoId: saida.id } })
  return { lancamentoId: parcela.lancamentoId, saldoCriado: restante.gt(0), somenteEfetivacao: false }
}

export async function estornarParcelaCartao(tx: Db, contaId: number, parcelaId: number) {
  const link = await bloquearVinculo(tx, contaId, parcelaId)
  if (!link) return null
  if (!link.parcela.pago) fail('A parcela não está paga.', 409)
  if (!link.pagamentoIndividualId || !link.contrapartidaIndividualId) fail('Esta parcela foi efetivada pelo pagamento da fatura. O estorno individual está disponível apenas para pagamentos feitos pela própria parcela.', 409)
  if (link.fatura.paga) {
    const individual = link.fatura.pagamentoId && await tx.cartaoParcela.count({ where: { faturaId: link.faturaId, pagamentoIndividualId: link.fatura.pagamentoId } })
    if (!individual) fail('A fatura foi quitada pelo pagamento consolidado. Não é possível estornar este abatimento separadamente após a quitação.', 409)
  }
  const ids = [link.pagamentoIndividualId, link.contrapartidaIndividualId]
  const estornos = await tx.lancamentoFinanceiro.updateMany({ where: { id: { in: ids }, contaId, origemSistema: 'CARTAO', ignorado: false }, data: { ignorado: true, status: 'PENDENTE' } })
  if (estornos.count !== 2) fail('O pagamento foi alterado. Recarregue os dados.', 409)
  await tx.parcelaFinanceiro.updateMany({ where: { lancamentoId: { in: ids }, lancamento: { contaId } }, data: { ignorado: true, pago: false, valorPago: null, dataPagamento: null } })
  await tx.parcelaFinanceiro.update({ where: { id: parcelaId }, data: { pago: false, valorPago: null, dataPagamento: null, formaPagamento: 'CREDITO' } })
  await tx.cartaoParcela.update({ where: { id: link.id }, data: { pagamentoIndividualId: null, contrapartidaIndividualId: null } })
  if (link.fatura.paga) await tx.faturaCartao.update({ where: { id: link.faturaId }, data: { paga: false, pagaEm: null, contaPagamentoId: null, pagamentoId: null, chavePagamento: null } })
  return { lancamentoId: link.parcela.lancamentoId }
}
