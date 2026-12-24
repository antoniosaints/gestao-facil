import Decimal from "decimal.js";
import { financialDateKey } from "../../helpers/financialDate";

export type ParcelaResumoCategoria = {
  id: number; valor: Decimal.Value; valorPago: Decimal.Value | null; pago: boolean;
  vencimento: Date; dataPagamento: Date | null;
  lancamento: { id: number; categoriaId: number; tipo: "RECEITA" | "DESPESA" };
};
const centavos = (value: Decimal.Value) => new Decimal(value).times(100).toDecimalPlaces(0).toNumber();
const novoTotal = () => ({ entradas: 0, saidas: 0, receber: 0, pagar: 0, atrasadoReceber: 0, atrasadoPagar: 0 });
type Total = ReturnType<typeof novoTotal>;
function dinheiro(total: Total) {
  return { entradas: total.entradas / 100, saidas: total.saidas / 100,
    resultado: (total.entradas - total.saidas) / 100,
    receber: total.receber / 100, pagar: total.pagar / 100,
    atrasadoReceber: total.atrasadoReceber / 100, atrasadoPagar: total.atrasadoPagar / 100,
    resultadoPrevisto: (total.entradas - total.saidas + total.receber - total.pagar) / 100 };
}

export function resumoCategoriaFinanceira(parcelas: ParcelaResumoCategoria[], categoriaIds: number[], ano: number, hoje = new Date()) {
  const ids = new Set(categoriaIds), lancamentos = new Set<number>(), parcelasCategoria = new Set<number>();
  const categoria = novoTotal(), geral = novoTotal();
  const meses = Array.from({ length: 12 }, (_, i) => ({ mes: `${ano}-${String(i + 1).padStart(2, "0")}`, ...novoTotal() }));
  const hojeKey = financialDateKey(hoje);
  const noAno = (key: string) => key.startsWith(`${ano}-`);
  for (const p of parcelas) {
    const pertence = ids.has(p.lancamento.categoriaId), receita = p.lancamento.tipo === "RECEITA";
    const pago = Math.max(0, centavos(p.valorPago ?? (p.pago ? p.valor : 0)));
    const vencimento = financialDateKey(p.vencimento);
    const pagamento = p.dataPagamento ? financialDateKey(p.dataPagamento) : "";
    let considerado = false;
    if (pago > 0 && noAno(pagamento)) {
      const key = receita ? "entradas" : "saidas";
      geral[key] += pago;
      if (pertence) { categoria[key] += pago; meses[Number(pagamento.slice(5, 7)) - 1][key] += pago; considerado = true; }
    }
    if (!p.pago && noAno(vencimento)) {
      const saldo = Math.max(0, centavos(p.valor) - pago);
      const key = receita ? "receber" : "pagar", atrasado = receita ? "atrasadoReceber" : "atrasadoPagar";
      geral[key] += saldo;
      if (vencimento < hojeKey) geral[atrasado] += saldo;
      if (pertence && saldo > 0) {
        categoria[key] += saldo;
        const mes = meses[Number(vencimento.slice(5, 7)) - 1];
        mes[key] += saldo;
        if (vencimento < hojeKey) { categoria[atrasado] += saldo; mes[atrasado] += saldo; }
        considerado = true;
      }
    }
    if (considerado) { lancamentos.add(p.lancamento.id); parcelasCategoria.add(p.id); }
  }
  return {
    resumo: { ...dinheiro(categoria), totalLancamentos: lancamentos.size, totalParcelas: parcelasCategoria.size },
    meses: meses.map(mes => ({ mes: mes.mes, ...dinheiro(mes) })),
    geral: { ...dinheiro(geral),
      participacaoEntradas: geral.entradas ? Math.round(categoria.entradas / geral.entradas * 10000) / 100 : 0,
      participacaoSaidas: geral.saidas ? Math.round(categoria.saidas / geral.saidas * 10000) / 100 : 0 },
  };
}
