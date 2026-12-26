import type { Prisma } from "../../../generated";
import { startOfDay } from "../../helpers/financialDate";
import { parcelaDaContaFinanceira } from "../../services/financeiro/contaFinanceiraCalculosPolicy";
import type { FinanceiroQueryFilters } from "./queryFilters";
import { buildLancamentoWhere } from "./tableFilters";
import type { FinanceSummaryScope } from "./tableSummaryFilter";
import { cartaoVinculoInclude } from "../../services/financeiro/cartaoLancamentoPolicy";
/** Período, situação e conta precisam corresponder à MESMA parcela da linha. */
export function buildParcelasListingWhere(
  contaId: number,
  filters: FinanceiroQueryFilters,
  referenceDate = new Date(),
  summary?: FinanceSummaryScope,
): Prisma.ParcelaFinanceiroWhereInput {
  const parent = buildLancamentoWhere(
    contaId,
    {
      ...filters,
      status: filters.status === "PARCIAL" ? "PARCIAL" : "TODOS",
      ignorado: "TODOS",
      contaFinanceiraId: undefined,
      inicio: undefined,
      fim: undefined,
    },
    undefined,
    referenceDate,
  );
  if (summary) {
    parent.tipo = summary.tipo;
    parent.ignorado = false;
    return { AND: [{ lancamento: parent }, summary.where] };
  }
  const and: Prisma.ParcelaFinanceiroWhereInput[] = [{ lancamento: parent }];
  if (filters.inicio || filters.fim)
    and.push({
      vencimento: {
        ...(filters.inicio ? { gte: filters.inicio } : {}),
        ...(filters.fim ? { lte: filters.fim } : {}),
      },
    });
  if (filters.status === "PAGO") and.push({ pago: true });
  if (filters.status === "PENDENTE") and.push({ pago: false });
  if (filters.status === "ATRASADO")
    and.push({ pago: false, vencimento: { lt: startOfDay(referenceDate) } });
  if (filters.contaFinanceiraId)
    and.push(parcelaDaContaFinanceira(filters.contaFinanceiraId));
  if (filters.ignorado === "COM_PARCELA_IGNORADA") and.push({ ignorado: true });
  if (filters.ignorado === "SEM_PARCELA_IGNORADA")
    and.push({ ignorado: false });
  return { AND: and };
}

export function buildParcelasListingOrderBy(
  field: unknown,
  direction: unknown,
): Prisma.ParcelaFinanceiroOrderByWithRelationInput[] {
  const order = direction === "desc" ? "desc" : "asc";
  let primary: Prisma.ParcelaFinanceiroOrderByWithRelationInput;
  if (field === "descricao" || field === "tipo")
    primary = { lancamento: { [field]: order } };
  else if (field === "categoriaId")
    primary = { lancamento: { categoria: { nome: order } } };
  else if (
    field === "valor" ||
    field === "numero" ||
    field === "dataPagamento" ||
    field === "id"
  )
    primary = { [field]: order };
  else primary = { vencimento: order };
  return [primary, { id: order }];
}

export const parcelaListingInclude = {
  cartaoVinculo: { include: cartaoVinculoInclude },
  CobrancasFinanceiras: { select: { id: true, externalLink: true } },
  lancamento: {
    select: {
      id: true,
      Uid: true,
      descricao: true,
      tipo: true,
      recorrente: true,
      recorrencia: { select: { id: true } },
      ignorado: true,
      contasFinanceiroId: true,
      clienteId: true,
      cliente: { select: { id: true, nome: true } },
      categoriaId: true,
      categoria: { select: { id: true, nome: true } },
      _count: { select: { parcelas: { where: { numero: { not: 0 } } } } },
    },
  },
} satisfies Prisma.ParcelaFinanceiroInclude;

export function parcelaListingRow(
  row: Prisma.ParcelaFinanceiroGetPayload<{
    include: typeof parcelaListingInclude;
  }>,
  now = new Date(),
) {
  const { lancamento, ...parcela } = row;
  return {
    ...parcela,
    valor: Number(row.valor),
    descricaoParcela: row.descricao,
    descricao: lancamento.descricao,
    lancamentoUid: lancamento.Uid,
    tipo: lancamento.tipo,
    modalidade: lancamento.recorrencia
      ? "RECORRENTE" as const
      : lancamento.recorrente ? "PARCELADO" as const : "AVISTA" as const,
    categoriaId: lancamento.categoriaId,
    categoria: lancamento.categoria,
    totalParcelas: lancamento._count.parcelas,
    contasFinanceiroId: lancamento.contasFinanceiroId,
    clienteId: lancamento.clienteId,
    cliente: lancamento.cliente,
    ignoradoParcela: row.ignorado,
    ignorado: row.ignorado || lancamento.ignorado,
    status: row.pago
      ? "PAGO"
      : row.vencimento < startOfDay(now)
        ? "ATRASADO"
        : "PENDENTE",
  };
}
