import type { Prisma } from "../../../generated";
import {
  applyIgnoredParcelaFilter,
  type parseFinanceiroFilters,
} from "./queryFilters";
import type { FinanceSummaryScope } from "./tableSummaryFilter";
import { startOfDay } from "../../helpers/financialDate";
import { parcelaDaContaFinanceira } from "../../services/financeiro/contaFinanceiraCalculosPolicy";

/** Uma ordem total evita que empates mudem de página no LIMIT/OFFSET. */
export function buildLancamentoOrderBy(sortBy: unknown, direction: unknown): Prisma.LancamentoFinanceiroOrderByWithRelationInput[] {
  const fields = ["id", "Uid", "tipo", "status", "descricao", "valorTotal", "dataLancamento", "categoriaId", "createdAt"];
  const field = typeof sortBy === "string" && fields.includes(sortBy) ? sortBy : "dataLancamento";
  const order = direction === "desc" ? "desc" : "asc";
  if (field === "categoriaId") return [{ categoria: { nome: order } }, { id: order }];
  return field === "id" ? [{ id: order }] : [{ [field]: order }, { id: order }];
}

export function buildLancamentoWhere(
  contaId: number,
  filters: ReturnType<typeof parseFinanceiroFilters>,
  summary?: FinanceSummaryScope,
  referenceDate: Date = new Date(),
): Prisma.LancamentoFinanceiroWhereInput {
  const where: Prisma.LancamentoFinanceiroWhereInput = {
    contaId,
  };

  if (summary) {
    where.tipo = summary.tipo;
    where.ignorado = false;
    where.AND = [{ parcelas: { some: summary.where } }];
  } else if (filters.tipo !== "TODOS") {
    where.tipo = filters.tipo;
  }

  if (!summary && filters.status !== "TODOS") {
    // O status agregado PARCIAL tem precedência sobre ATRASADO. Consultar as
    // parcelas mantém visíveis todas as dívidas, inclusive entradas já pagas.
    switch (filters.status) {
      case "PENDENTE":
        where.AND = [{ parcelas: { some: { pago: false } } }];
        break;
      case "ATRASADO":
        where.AND = [{ parcelas: { some: { pago: false, vencimento: { lt: startOfDay(referenceDate) } } } }];
        break;
      case "PARCIAL":
        where.AND = [
          { parcelas: { some: { pago: true } } },
          { parcelas: { some: { pago: false } } },
        ];
        break;
      case "PAGO":
        where.AND = [
          { parcelas: { some: { pago: true }, none: { pago: false } } },
        ];
        break;
    }
  }

  if (filters.origem && filters.origem !== "TODOS") {
    where.origemSistema = filters.origem;
  }

  if (filters.modalidade === "PARCELADOS") {
    where.recorrente = true;
    where.recorrencia = { is: null };
  }

  if (filters.modalidade === "RECORRENTES") {
    where.recorrencia = { isNot: null };
  }

  // O estado de ignorado é operacionalmente definido nas parcelas. Assim, um
  // lançamento entra no filtro assim que qualquer uma de suas parcelas tiver
  // sido ignorada, mesmo que as demais ainda estejam ativas.
  applyIgnoredParcelaFilter(where, filters.ignorado);

  if (!summary && filters.contaFinanceiraId) {
    const and = where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : [];
    where.AND = [...and, { parcelas: { some: parcelaDaContaFinanceira(filters.contaFinanceiraId) } }];
  }

  if (filters.categoriaId) {
    where.categoriaId = filters.categoriaId;
  }

  if (filters.clienteId) {
    where.clienteId = filters.clienteId;
  }

  if (!summary && (filters.inicio || filters.fim)) {
    // O período seleciona o cabeçalho se QUALQUER parcela vencer nele. O include
    // continua retornando o cronograma completo, inclusive nas visões de valor total.
    const and = where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : [];
    where.AND = [...and, { parcelas: { some: { vencimento: {
      ...(filters.inicio ? { gte: filters.inicio } : {}),
      ...(filters.fim ? { lte: filters.fim } : {}),
    } } } }];
  }

  if (filters.search) {
    where.OR = [
      { descricao: { contains: filters.search } },
      { Uid: { contains: filters.search } },
      { venda: { Uid: { contains: filters.search } } },
      { categoria: { nome: { contains: filters.search } } },
      { cliente: { nome: { contains: filters.search } } },
      { ContasFinanceiro: { nome: { contains: filters.search } } },
      { assinaturaPagar: { nomeServico: { contains: filters.search } } },
    ];
  }

  return where;
}
