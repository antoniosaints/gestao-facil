import Decimal from "decimal.js";
import { eachMonthOfInterval, endOfMonth, financialDateKey, startOfMonth, subMonths } from "../../helpers/financialDate";

type ParcelaSaldoMensal = {
  pago: boolean; valor: unknown; valorPago?: unknown | null; vencimento: Date;
  lancamento: { tipo: "RECEITA" | "DESPESA" };
};

export function periodoComparacaoSaldoMensal(inicio: Date, fim: Date) {
  const quantidade = eachMonthOfInterval({ start: inicio, end: fim }).length;
  return { inicio: subMonths(startOfMonth(inicio), quantidade), fim: endOfMonth(subMonths(inicio, 1)) };
}

export function analisarSaldoMensal(parcelas: ParcelaSaldoMensal[], inicio: Date, fim: Date) {
  const anterior = periodoComparacaoSaldoMensal(inicio, fim);
  const criarMeses = (de: Date, ate: Date) => eachMonthOfInterval({ start: de, end: ate }).map(ref => {
    const referencia = financialDateKey(ref).slice(0, 7);
    let receitas = new Decimal(0), despesas = new Decimal(0), parcelasReceita = 0, parcelasDespesa = 0;
    for (const parcela of parcelas) {
      if (!parcela.pago || financialDateKey(parcela.vencimento).slice(0, 7) !== referencia) continue;
      const valor = new Decimal(String(parcela.valorPago ?? parcela.valor));
      if (parcela.lancamento.tipo === "RECEITA") { receitas = receitas.plus(valor); parcelasReceita++; }
      else { despesas = despesas.plus(valor); parcelasDespesa++; }
    }
    return {
      referencia,
      label: ref.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", month: "short", year: "numeric" }),
      receitas: receitas.toNumber(), despesas: despesas.toNumber(), saldo: receitas.minus(despesas).toNumber(),
      parcelasReceita, parcelasDespesa,
    };
  });
  const meses = criarMeses(inicio, fim);
  const mesesAnteriores = criarMeses(anterior.inicio, anterior.fim);
  const totalizar = (registros: typeof meses) => {
    const receitas = registros.reduce((soma, mes) => soma.plus(mes.receitas), new Decimal(0));
    const despesas = registros.reduce((soma, mes) => soma.plus(mes.despesas), new Decimal(0));
    return { receitas: receitas.toNumber(), despesas: despesas.toNumber(), saldo: receitas.minus(despesas).toNumber() };
  };
  const total = totalizar(meses), totalAnterior = totalizar(mesesAnteriores);
  return {
    base: "PAGAS_POR_VENCIMENTO" as const,
    inicio: financialDateKey(startOfMonth(inicio)), fim: financialDateKey(endOfMonth(fim)),
    meses, total,
    comparacao: {
      inicio: financialDateKey(anterior.inicio), fim: financialDateKey(anterior.fim), meses: mesesAnteriores,
      total: totalAnterior, variacao: new Decimal(total.saldo).minus(totalAnterior.saldo).toNumber(),
    },
  };
}
