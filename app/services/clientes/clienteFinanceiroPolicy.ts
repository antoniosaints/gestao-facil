import { addMonths, differenceInCalendarDays, financialDateKey, startOfDay, startOfMonth } from '../../helpers/financialDate';

export interface ParcelaCliente {
  id: number;
  valor: unknown;
  valorPago: unknown;
  pago: boolean;
  vencimento: Date;
  dataPagamento: Date | null;
  lancamento: { tipo: 'RECEITA' | 'DESPESA'; clienteId?: number | null; descricao?: string };
}

const money = (value: unknown) => Math.max(0, Number(value) || 0);
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
export const saldoParcelaCliente = (p: ParcelaCliente) => p.pago ? 0 : round(Math.max(0, money(p.valor) - money(p.valorPago)));
const recebidoParcela = (p: ParcelaCliente) => money(p.valorPago ?? (p.pago ? p.valor : 0));

/** Indicador interno explicável. Só receitas avaliam o comportamento do cliente. */
export function calcularScoreCliente(parcelas: ParcelaCliente[], agora = new Date()) {
  const hoje = startOfDay(agora);
  const inicioHistorico = addMonths(startOfMonth(agora), -11);
  const receitas = parcelas.filter(p => p.lancamento.tipo === 'RECEITA' && money(p.valor) > 0);
  const abertas = receitas.filter(p => saldoParcelaCliente(p) > 0);
  const vencidas = abertas.filter(p => p.vencimento < hoje);
  const pagas = receitas.filter(p => p.pago && p.dataPagamento && p.dataPagamento >= inicioHistorico && p.dataPagamento <= agora);
  const atrasadasPagas = pagas.filter(p => differenceInCalendarDays(p.dataPagamento!, p.vencimento) > 0);
  const totalReceber = round(abertas.reduce((s, p) => s + saldoParcelaCliente(p), 0));
  const totalVencido = round(vencidas.reduce((s, p) => s + saldoParcelaCliente(p), 0));
  const maiorAtrasoDias = vencidas.reduce((max, p) => Math.max(max, differenceInCalendarDays(hoje, p.vencimento)), 0);
  // Meses com obrigações avaliáveis: parcelas pagas ou que já venceram.
  const avaliaveis = [...pagas, ...vencidas];
  const mesReferencia = (p: ParcelaCliente) => financialDateKey(p.vencimento < inicioHistorico ? inicioHistorico : p.vencimento > agora ? agora : p.vencimento).slice(0, 7);
  const mesesAvaliados = new Set(avaliaveis.map(mesReferencia));
  const mesesComAtraso = new Set([...vencidas, ...atrasadasPagas].map(mesReferencia));
  const frequenciaAtraso = Math.min(1, mesesComAtraso.size / Math.max(1, mesesAvaliados.size));
  const pontualidade = pagas.length ? 1 - atrasadasPagas.length / pagas.length : 0.5;
  const proporcaoVencida = totalReceber ? totalVencido / totalReceber : 0;
  const semHistorico = !pagas.length && !vencidas.length;
  const valor = semHistorico ? 50 : Math.max(0, Math.min(100, Math.round(
    35 * pontualidade + 30 * (1 - proporcaoVencida) + 20 * (1 - Math.min(1, maiorAtrasoDias / 60)) + 15 * (1 - frequenciaAtraso),
  )));
  const faixa = semHistorico ? 'SEM_HISTORICO' : valor >= 85 ? 'EXCELENTE' : valor >= 70 ? 'BOM' : valor >= 40 ? 'ATENCAO' : 'CRITICO';
  return {
    valor, faixa, totalReceber, totalVencido, maiorAtrasoDias,
    parcelasVencidas: vencidas.length, pagamentosAvaliados: pagas.length,
    pagamentosEmAtraso: atrasadasPagas.length, mesesComAtraso: mesesComAtraso.size,
    pontualidade: pagas.length ? Math.round(pontualidade * 100) : null,
    atualizadoEm: agora.toISOString(),
  };
}

export function resumirFinanceiroCliente(parcelas: ParcelaCliente[], agora = new Date()) {
  const mesAtual = financialDateKey(agora).slice(0, 7);
  const evolucao = Array.from({ length: 6 }, (_, index) => ({
    mes: financialDateKey(addMonths(startOfMonth(agora), index - 5)).slice(0, 7),
    previstoReceber: 0, previstoPagar: 0, recebido: 0, pago: 0,
  }));
  let recebido = 0, pago = 0, pendenteReceber = 0, pendentePagar = 0, receberMes = 0, pagarMes = 0;
  for (const parcela of parcelas) {
    const receita = parcela.lancamento.tipo === 'RECEITA';
    const saldo = saldoParcelaCliente(parcela);
    const realizado = recebidoParcela(parcela);
    if (receita) { recebido += realizado; pendenteReceber += saldo; }
    else { pago += realizado; pendentePagar += saldo; }
    const vencimentoMes = financialDateKey(parcela.vencimento).slice(0, 7);
    if (vencimentoMes === mesAtual) {
      if (receita) receberMes += saldo;
      else pagarMes += saldo;
    }
    const previsao = evolucao.find(m => m.mes === vencimentoMes);
    // Uma baixa parcial gera outra parcela para o saldo. A parcela encerrada
    // contribui só com o valor baixado, evitando duplicar o compromisso original.
    if (previsao) previsao[receita ? 'previstoReceber' : 'previstoPagar'] += parcela.pago ? realizado : money(parcela.valor);
    if (parcela.dataPagamento && parcela.dataPagamento <= agora) {
      const caixa = evolucao.find(m => m.mes === financialDateKey(parcela.dataPagamento!).slice(0, 7));
      if (caixa) caixa[receita ? 'recebido' : 'pago'] += realizado;
    }
  }
  return {
    recebido: round(recebido), pago: round(pago), pendenteReceber: round(pendenteReceber), pendentePagar: round(pendentePagar),
    mes: { referencia: mesAtual, receber: round(receberMes), pagar: round(pagarMes) },
    evolucao: evolucao.map(m => ({ mes: m.mes, previstoReceber: round(m.previstoReceber), previstoPagar: round(m.previstoPagar), recebido: round(m.recebido), pago: round(m.pago) })),
    proximosVencimentos: parcelas.filter(p => saldoParcelaCliente(p) > 0)
      .sort((a, b) => a.vencimento.getTime() - b.vencimento.getTime() || a.id - b.id).slice(0, 5)
      .map(p => ({ id: p.id, descricao: p.lancamento.descricao || 'Lançamento', tipo: p.lancamento.tipo, vencimento: financialDateKey(p.vencimento), valor: saldoParcelaCliente(p), atrasada: p.vencimento < startOfDay(agora) })),
  };
}
