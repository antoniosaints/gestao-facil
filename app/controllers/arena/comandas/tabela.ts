import { Request, Response } from "express";
import { prisma } from "../../../utils/prisma";
import { buildArenaComandaWhere } from "./tableFilters";
import { getCustomRequest } from "../../../helpers/getCustomRequest";

export const ListagemComandas = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const {
    limit = "10",
    page = "1",
  } = req.query as { limit: string; page: string };

  try {
    const model = prisma.comandaVenda;

    const where = buildArenaComandaWhere(customData.contaId, req.query);

    const take = Number(limit);
    const skip = (Number(page) - 1) * take;

    const [data, total] = await Promise.all([
      model.findMany({
        where,
        include: {
          Cliente: true,
          vendas: true
        },
        skip,
        take,
        orderBy: { id: "asc" },
      }),
      model.count({ where }),
    ]);

    const totalPages = Math.ceil(total / take);

    res.json({
      data,
      pagination: {
        total,
        page: Number(page),
        limit: take,
        totalPages,
      },
    });
  } catch (err: any) {
    res.status(err instanceof RangeError ? 400 : 500).json({ message: err.message || "Erro ao buscar os dados" });
  }
};
