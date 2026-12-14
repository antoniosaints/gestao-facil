import { createHash } from 'node:crypto'
import Decimal from 'decimal.js'
import { AppRequirementError } from '../../utils/appRequirementError'
import { financialDateKey } from '../../helpers/financialDate'
import { dataDaFatura } from './planejamentoPolicy'
import { resumoPagamentoFatura } from './cartaoPagamentoPolicy'

type Fatura = {
  id: number; referencia: string; vencimento: Date; paga: boolean; valor: Decimal.Value
  parcelas: Array<{ pagamentoIndividualId?: number | null; parcela: { valor: Decimal.Value; pago?: boolean } }>
}
export type AvisoLimiteCartao = {
  cartaoId: number; cartaoNome: string; limite: number; utilizado: number; disponivel: number
  valorDespesa: number; excedente: number; totalFaturasPendentes: number; faturasAtrasadas: number
  faturasPendentes: Array<{ id: number; referencia: string; vencimento: string; saldoDevedor: number }>
  confirmacao: string
}
export class ConfirmacaoLimiteCartaoError extends AppRequirementError {
  constructor(public details: AvisoLimiteCartao) {
    super('Esta despesa ultrapassa o limite disponível do cartão. Confirme para continuar.', 'CARTAO_LIMITE_EXCEDIDO', 409)
  }
}
export function avisoLimiteCartao(
  contaId: number,
  cartao: { id: number; nome: string; limite: Decimal.Value },
  valorDespesa: Decimal.Value,
  faturas: Fatura[],
  hoje = financialDateKey(new Date()),
): AvisoLimiteCartao | null {
  const pendentes = faturas.filter(f => !f.paga).map(f => ({
    id: f.id, referencia: f.referencia, vencimento: dataDaFatura(f.vencimento), saldoDevedor: resumoPagamentoFatura(f).saldoDevedor,
  })).filter(f => f.saldoDevedor > 0).sort((a, b) => a.vencimento.localeCompare(b.vencimento) || a.id - b.id)
  const limite = new Decimal(cartao.limite)
  const utilizado = pendentes.reduce((s, f) => s.plus(f.saldoDevedor), new Decimal(0))
  const despesa = new Decimal(valorDespesa)
  const excedente = utilizado.plus(despesa).minus(limite)
  if (excedente.lte(0)) return null
  // A confirmação vale para estes valores e estas faturas. Se mudarem enquanto
  // o usuário decide, a operação exige um novo aviso com os dados atualizados.
  const confirmacao = createHash('sha256').update(JSON.stringify({ contaId, cartaoId: cartao.id, limite: limite.toFixed(2), valorDespesa: despesa.toFixed(2), pendentes })).digest('hex')
  return {
    cartaoId: cartao.id, cartaoNome: cartao.nome, limite: limite.toNumber(), utilizado: utilizado.toNumber(),
    disponivel: Decimal.max(0, limite.minus(utilizado)).toNumber(), valorDespesa: despesa.toNumber(), excedente: excedente.toNumber(),
    totalFaturasPendentes: pendentes.length, faturasAtrasadas: pendentes.filter(f => f.vencimento < hoje).length,
    faturasPendentes: pendentes.slice(0, 3), confirmacao,
  }
}
