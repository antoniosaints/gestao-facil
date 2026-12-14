import Decimal from "decimal.js";
import { contaFinanceiraEfetivaId } from "../financeiro/contaFinanceiraCalculosPolicy";
import { parcelaDaContaFinanceira } from "../financeiro/contaFinanceiraCalculosPolicy";
import { resolveLancamentoStatusFromParcelas } from "../financeiro/parcelaFinanceiraPolicy";
import { startOfDay, endOfDay } from "../../helpers/financialDate";
import type { Prisma } from "../../../generated/client";
import type { z } from "zod";
import type { apiLancamentoQuerySchema, apiParcelaQuerySchema } from "./schemas";

const num = (value: unknown) => new Decimal(String(value ?? 0)).toNumber();

export function serializeLancamento<T extends Record<string, any>>(row: T) {
  return {
    ...row,
    ...(row.parcelas?.length && row.parcelas.every((p: any) => p.vencimento != null) ? { status: resolveLancamentoStatusFromParcelas(row.parcelas.filter((p: any) => !p.ignorado)) } : {}),
    valorTotal: num(row.valorTotal),
    desconto: num(row.desconto),
    parcelas: (row.parcelas ?? []).map((parcela: any) => ({
      ...parcela,
      valor: num(parcela.valor),
      valorPago: parcela.valorPago === null || parcela.valorPago === undefined ? null : num(parcela.valorPago),
    })),
  };
}

export function lancamentoWhereApi(contaId: number, query: z.output<typeof apiLancamentoQuerySchema>, hoje = new Date()): Prisma.LancamentoFinanceiroWhereInput {
  const parcela: Prisma.ParcelaFinanceiroWhereInput = { ignorado: false, ...(query.contaFinanceiraId ? parcelaDaContaFinanceira(query.contaFinanceiraId) : {}) };
  if (query.status === "PENDENTE" || query.status === "ATRASADO" || query.status === "PARCIAL") parcela.pago = false;
  if (query.status === "ATRASADO") parcela.vencimento = { lt: startOfDay(hoje) };
  if (query.status === "PAGO") parcela.pago = true;
  return {
    contaId, ignorado: false,
    ...(query.tipo ? { tipo: query.tipo } : {}),
    ...(query.categoriaId ? { categoriaId: query.categoriaId } : {}),
    ...(query.clienteId ? { clienteId: query.clienteId } : {}),
    ...(query.vendaId ? { vendaId: query.vendaId } : {}),
    ...(query.search ? { OR: [{ descricao: { contains: query.search } }, { Uid: { contains: query.search } }] } : {}),
    ...(query.inicio || query.fim ? { dataLancamento: { ...(query.inicio ? { gte: startOfDay(query.inicio) } : {}), ...(query.fim ? { lte: endOfDay(query.fim) } : {}) } } : {}),
    parcelas: { some: parcela, ...(query.status === "PAGO" ? { none: { pago: false, ignorado: false } } : {}) },
    ...(query.status === "PARCIAL" ? { AND: [{ parcelas: { some: { pago: true, ignorado: false } } }] } : {}),
  };
}
export function parcelaWhereApi(contaId: number, query: z.output<typeof apiParcelaQuerySchema>, hoje = new Date()): Prisma.ParcelaFinanceiroWhereInput {
  return {
    ignorado: false,
    ...(query.lancamentoId ? { lancamentoId: query.lancamentoId } : {}),
    ...(query.contaFinanceiraId ? parcelaDaContaFinanceira(query.contaFinanceiraId) : {}),
    ...(query.status ? { pago: query.status === "PAGO" } : {}),
    ...(query.inicio || query.fim || query.status === "ATRASADO" ? { vencimento: { ...(query.inicio ? { gte: startOfDay(query.inicio) } : {}), ...(query.fim ? { lte: endOfDay(query.fim) } : {}), ...(query.status === "ATRASADO" ? { lt: startOfDay(hoje) } : {}) } } : {}),
    lancamento: { contaId, ignorado: false, ...(query.tipo ? { tipo: query.tipo } : {}), ...(query.clienteId ? { clienteId: query.clienteId } : {}), ...(query.search ? { OR: [{ descricao: { contains: query.search } }, { Uid: { contains: query.search } }] } : {}) },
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

