import Decimal from 'decimal.js'
type VinculoPago = { pagamentoIndividualId?: number | null; parcela: { valor: Decimal.Value; pago?: boolean } }
export function abatimentosIndividuais(parcelas: VinculoPago[]) {
  return parcelas.reduce((total, v) => v.parcela.pago || v.pagamentoIndividualId ? total.plus(v.parcela.valor) : total, new Decimal(0))
}
export function resumoPagamentoFatura(fatura: { valor: Decimal.Value; paga: boolean; parcelas: VinculoPago[] }) {
  const total = new Decimal(fatura.valor)
  const individual = abatimentosIndividuais(fatura.parcelas)
  const pago = fatura.paga ? total : individual
  return { valor: total.toNumber(), valorPago: pago.toNumber(), saldoDevedor: Decimal.max(0, total.minus(pago)).toNumber() }
}
