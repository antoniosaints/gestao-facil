import {
  buildParcelasListingWhere,
  buildParcelasListingOrderBy,
  parcelaListingInclude,
  parcelaListingRow,
} from "./parcelasListingPolicy";
import type { Request, Response } from "express";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { isAccountOverdue } from "../../routers/web";
import { clampPageSize, parsePage } from "../../utils/pagination";
import { prisma } from "../../utils/prisma";
import { atualizarStatusLancamentos } from "./hooks";
import {
  applyTotalParcelasFilter,
  parseFinanceiroFilters,
} from "./queryFilters";
import { getFinanceSummaryScope } from "./tableSummaryFilter";

export async function tableParcelasFinanceiro(
  req: Request,
  res: Response,
): Promise<any> {
  if (await isAccountOverdue(req))
    return res
      .status(404)
      .json({ message: "Conta inativa ou bloqueada, verifique seu plano" });
  const { contaId } = getCustomRequest(req).customData;
  await atualizarStatusLancamentos(contaId);
  const page = parsePage(req.query.page);
  const pageSize = clampPageSize(req.query.pageSize);
  const filters = parseFinanceiroFilters(req);
  const now = new Date();
  const summary = getFinanceSummaryScope(
    req.query.resumo,
    parseFinanceiroFilters(req, { defaultRange: "current-month" }),
  );
  const where = buildParcelasListingWhere(contaId, filters, now, summary);
  // Os limites de valor continuam usando o total do lançamento, como nos filtros avançados.
  const parent = await applyTotalParcelasFilter({ contaId }, contaId, filters);
  where.AND = [
    ...(Array.isArray(where.AND) ? where.AND : []),
    { lancamento: parent },
  ];
  const [total, data] = await Promise.all([
    prisma.parcelaFinanceiro.count({ where }),
    prisma.parcelaFinanceiro.findMany({
      where,
      include: parcelaListingInclude,
      orderBy: buildParcelasListingOrderBy(req.query.sortBy, req.query.order),
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return res.json({
    data: data.map((row) => parcelaListingRow(row, now)),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}
