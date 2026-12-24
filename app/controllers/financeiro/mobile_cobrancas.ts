import { cobrancaOrigemInclude, origensDaCobranca } from "../../services/financeiro/cobrancaOrigemService";
import { positiveId } from "../../utils/positiveId";
import { Request, Response } from "express";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { prisma } from "../../utils/prisma";
import { Prisma } from "../../../generated";
import { buildOperationalChargeWhere } from "../../services/financeiro/chargeVisibilityService";

export const ListagemMobileCobrancas = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const {
    search = undefined,
    limit = "10",
    page = "1",
  } = req.query as { search: string; limit: string; page: string };

  try {
    const model = prisma.cobrancasFinanceiras;

    const where: Prisma.CobrancasFinanceirasWhereInput = buildOperationalChargeWhere(
      customData.contaId,
      positiveId(req.query.clienteId),
    );
    if (search) {
      where.OR = [
        { gateway: { contains: search } },
        { idCobranca: { contains: search } },
        { Uid: { contains: search } },
        { observacao: { contains: search } },
      ];
    }

    const take = Number(limit);
    const skip = (Number(page) - 1) * take;

    const [data, total] = await Promise.all([
      model.findMany({
        include: cobrancaOrigemInclude,
        where,
        skip,
        take,
        orderBy: [{ dataVencimento: "desc" }, { id: "asc" }],
      }),
      model.count({ where }),
    ]);

    const totalPages = Math.ceil(total / take);

    res.json({
      data: data.map(row => ({ ...row, origens: origensDaCobranca(row) })),
      pagination: {
        total,
        page: Number(page),
        limit: take,
        totalPages,
      },
    });
  } catch (err: any) {
    res.status(500).json({ message: err.message || "Erro ao buscar os dados" });
  }
};
