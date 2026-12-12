import Decimal from "decimal.js";
import { contaFinanceiraEfetivaId } from "../financeiro/contaFinanceiraCalculosPolicy";

const num = (value: unknown) => new Decimal(String(value ?? 0)).toNumber();

export function serializeLancamento<T extends Record<string, any>>(row: T) {
  return {
    ...row,
    valorTotal: num(row.valorTotal),
    desconto: num(row.desconto),
    parcelas: (row.parcelas ?? []).map((parcela: any) => ({
      ...parcela,
      valor: num(parcela.valor),
      valorPago: parcela.valorPago === null || parcela.valorPago === undefined ? null : num(parcela.valorPago),
    })),
  };
}

export type Pendente = {
  contaFinanceira: number | null;
  valor: unknown;
  lancamento: { tipo: "RECEITA" | "DESPESA"; contasFinanceiroId: number | null };
};

/** Soma receitas menos despesas pendentes por conta financeira efetiva. */
export function somarPendentesPorConta(parcelas: Pendente[]) {
  const totais = new Map<number, { aReceber: Decimal; aPagar: Decimal }>();
  for (const parcela of parcelas) {
    const contaId = contaFinanceiraEfetivaId(parcela as any);
    if (!contaId) continue;
    const atual = totais.get(contaId) ?? { aReceber: new Decimal(0), aPagar: new Decimal(0) };
    if (parcela.lancamento.tipo === "RECEITA") atual.aReceber = atual.aReceber.plus(String(parcela.valor));
    else atual.aPagar = atual.aPagar.plus(String(parcela.valor));
    totais.set(contaId, atual);
  }
  return totais;
}

