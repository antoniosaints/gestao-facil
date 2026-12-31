import { arenaTableParams, arenaTableResponse } from '../tablePagination';
import { Request, Response } from "express";
import { prisma } from "../../../utils/prisma";
import { Prisma } from "../../../../generated";
import { getCustomRequest } from "../../../helpers/getCustomRequest";

export const ListagemQuadras = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const {
    search = undefined,
    limit = "10",
    page = "1",
  } = req.query as { search: string; limit: string; page: string };

  try {
    const model = prisma.arenaQuadras;

    const where: Prisma.ArenaQuadrasWhereInput = { contaId: customData.contaId };

    if (req.query.active === 'true') where.active = true;
    else if (req.query.active === 'false') where.active = false;

    if (search) {
      where.OR = [
        { name: { contains: search } },
        { description: { contains: search } },
      ];
    }

    const pagination = arenaTableParams(req.query, ["name", "active", "precoHora", "tempoReserva", "tempoMinimo"], "name");
    const { take, skip } = pagination;

    const [data, total] = await Promise.all([
      model.findMany({
        where,
        skip,
        take,
        orderBy: pagination.orderBy,
      }),
      model.count({ where }),
    ]);

    res.json(arenaTableResponse(data, total, pagination));
  } catch (err: any) {
    res.status(500).json({ message: err.message || "Erro ao buscar os dados" });
  }
};
