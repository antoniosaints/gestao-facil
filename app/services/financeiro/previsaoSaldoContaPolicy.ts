import Decimal from "decimal.js";
import { endOfMonth, startOfMonth } from "../../helpers/financialDate";
import { contaFinanceiraEfetivaId, parcelaTemBaixaLegadaCartao, type VinculoSaldoCartao } from "./contaFinanceiraCalculosPolicy";

export function periodoPrevisaoConta(mes: unknown) {
  if (mes === undefined) return undefined;
  if (typeof mes !== "string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(mes)) {
    throw Object.assign(new Error("Informe o mês da previsão no formato AAAA-MM."), {
      status: 400, code: "MES_PREVISAO_INVALIDO",
    });
  }
  return { mes, inicio: startOfMonth(`${mes}-01`), fim: endOfMonth(`${mes}-01`) };
}

export type PeriodoPrevisaoConta = NonNullable<ReturnType<typeof periodoPrevisaoConta>>;
type ParcelaPrevisao = {
  contaFinanceira: number | null;
  valor: unknown;
  pago: boolean;
  vencimento: Date;
  cartaoVinculo?: VinculoSaldoCartao | null;
  lancamento: { tipo: "RECEITA" | "DESPESA"; contasFinanceiroId: number | null };
};

export function calcularPendenciasMesPorConta(parcelas: ParcelaPrevisao[], periodo: PeriodoPrevisaoConta) {
  const totais = new Map<number, { entradas: Decimal; saidas: Decimal }>();
  for (const parcela of parcelas) {
    if (parcela.pago || parcelaTemBaixaLegadaCartao(parcela)
      || parcela.vencimento < periodo.inicio || parcela.vencimento > periodo.fim) continue;
    const id = contaFinanceiraEfetivaId(parcela);
    if (!id) continue;
    const total = totais.get(id) ?? { entradas: new Decimal(0), saidas: new Decimal(0) };
    const valor = new Decimal(String(parcela.valor ?? 0));
    if (parcela.lancamento.tipo === "RECEITA") total.entradas = total.entradas.plus(valor);
    else total.saidas = total.saidas.plus(valor);
    totais.set(id, total);
  }
  return new Map(Array.from(totais, ([id, total]) => [id, {
    entradasPendentesMes: total.entradas.toNumber(),
    saidasPendentesMes: total.saidas.toNumber(),
    variacao: total.entradas.minus(total.saidas).toNumber(),
  }]));
}
