import { cartaoVinculoInclude } from "../../services/financeiro/cartaoLancamentoPolicy";
import { Request, Response } from "express";
import { clampPageSize, parsePage } from "../../utils/pagination";
import { prisma } from "../../utils/prisma";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { isAccountOverdue } from "../../routers/web";
import {
  applyTotalParcelasFilter,
  parseFinanceiroFilters,
} from "./queryFilters";
import { atualizarStatusLancamentos } from "./hooks";
import { buildLancamentoOrderBy, buildLancamentoWhere } from "./tableFilters";
import { isDerivedListingSort, rankedLancamentoPageIds } from "../../services/financeiro/lancamentoListingSort";
import {
  getFinanceSummaryScope,
  summarizeMatchingParcels,
} from "./tableSummaryFilter";

export const tableFinanceiro = async (
  req: Request,
  res: Response,
): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  if (await isAccountOverdue(req)) {
    return res.status(404).json({
      message: "Conta inativa ou bloqueada, verifique seu plano",
    });
  }

  // A listagem é a referência visual do ciclo financeiro. Sincronizamos antes
  // de consultar para não manter como pendente uma parcela já efetivada.
  await atualizarStatusLancamentos(customData.contaId);

  const page = parsePage(req.query.page);
  const pageSize = clampPageSize(req.query.pageSize);
  const filters = parseFinanceiroFilters(req);
  const summary = getFinanceSummaryScope(
    req.query.resumo,
    parseFinanceiroFilters(req, { defaultRange: "current-month" }),
  );
  const orderBy = buildLancamentoOrderBy(req.query.sortBy, req.query.order);

  const where = await applyTotalParcelasFilter(
    buildLancamentoWhere(customData.contaId, filters, summary),
    customData.contaId,
    filters,
  );
  const rankedIds = isDerivedListingSort(req.query.sortBy)
    ? await rankedLancamentoPageIds(customData.contaId, where, {
      field: req.query.sortBy, order: req.query.order, page, pageSize,
    })
    : null;

  const [total, data, contasForaDoResumo] = await Promise.all([
    prisma.lancamentoFinanceiro.count({ where }),
    prisma.lancamentoFinanceiro.findMany({
      where: rankedIds ? { AND: [where, { id: { in: rankedIds } }] } : where,
      include: {
        parcelas: {
          include: { cartaoVinculo: { include: cartaoVinculoInclude } },
          orderBy: [{ vencimento: "asc" }, { numero: "asc" }, { id: "asc" }],
        },
        recorrencia: true,
        categoria: true,
        cliente: true,
        ContasFinanceiro: true,
        assinaturaPagar: {
          select: {
            id: true,
            nomeServico: true,
            icone: true,
            corDestaque: true,
          },
        },
      },
      orderBy,
      skip: rankedIds ? 0 : (page - 1) * pageSize,
      take: pageSize,
    }),
    summary
      ? prisma.contasFinanceiro.findMany({
          where: { contaId: customData.contaId, ignorarNosCalculos: true },
          select: { id: true },
        })
      : [],
  ]);
  const contasIgnoradas = new Set(contasForaDoResumo.map((conta) => conta.id));
  const byId = new Map(data.map(row => [row.id, row]));
  const orderedData = rankedIds ? rankedIds.flatMap(id => byId.has(id) ? [byId.get(id)!] : []) : data;

  res.json({
    data: summary
      ? orderedData.map((row) => ({
          ...row,
          ...summarizeMatchingParcels(row.parcelas, summary, contasIgnoradas, row.contasFinanceiroId),
        }))
      : orderedData,
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  });
};
