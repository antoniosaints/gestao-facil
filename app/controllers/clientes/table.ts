import { Request, Response } from "express";
import { clampPageSize, parsePage, sanitizeOrder, sanitizeSort } from "../../utils/pagination";
import { prisma } from "../../utils/prisma";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { isAccountOverdue } from "../../routers/web";
import { buildPeopleWhere } from "./queryFilters";
import { paginaClientesPorScore, scoresDaPagina } from "../../services/clientes/clienteScoreService";

export const tableClientes = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData;

  if (await isAccountOverdue(req))
    return res.status(404).json({
      message: "Conta inativa ou bloqueada, verifique seu plano",
    });

  const page = parsePage(req.query.page);
  const pageSize = clampPageSize(req.query.pageSize);
  const sortBy = (req.query.sortBy as string) || "id";
  const order = req.query.order || "asc";
  const where = buildPeopleWhere(customData.contaId, req.query);

  const total = await prisma.clientesFornecedores.count({ where });
  if (sortBy === "score") {
    const data = await paginaClientesPorScore(customData.contaId, where, {
      page, pageSize, order: sanitizeOrder(order),
    });
    return res.json({ data, page, pageSize, total, totalPages: Math.ceil(total / pageSize) });
  }
  const data = await prisma.clientesFornecedores.findMany({
    where,
    orderBy: sanitizeSort(sortBy, order),
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  const scores = await scoresDaPagina(customData.contaId, data);
  res.json({
    data: data.map(cliente => ({ ...cliente, score: scores.get(cliente.id) })),
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  });
};
