import { cobrancaOrigemInclude, origensDaCobranca } from "../../services/financeiro/cobrancaOrigemService";
import { positiveId } from "../../utils/positiveId";
import { Request, Response } from "express";
import { clampPageSize, sanitizeSort } from "../../utils/pagination";
import { prisma } from "../../utils/prisma";
import { Prisma } from "../../../generated";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { isAccountOverdue } from "../../routers/web";
import { buildOperationalChargeWhere } from "../../services/financeiro/chargeVisibilityService";

export const tableCobrancas = async (
  req: Request,
  res: Response
): Promise<any> => {
    try {
        const customData = getCustomRequest(req).customData;
        if (await isAccountOverdue(req)) {
          return res.status(404).json({
            message: "Conta inativa ou bloqueada, verifique seu plano",
          });
        }
      
        const page = parseInt(req.query.page as string) || 1;
        const pageSize = clampPageSize(req.query.pageSize);
        const search = (req.query.search as string) || "";
        const sortBy = (req.query.sortBy as string) || "dataVencimento";
        const order = req.query.order || "asc";
      
        const where: Prisma.CobrancasFinanceirasWhereInput = buildOperationalChargeWhere(
          customData.contaId,
          positiveId(req.query.clienteId),
        );
      
        if (search) {
          where.OR = [
            { Uid: { contains: search } },
            { idCobranca: { contains: search } },
            { gateway: { contains: search } },
            { observacao: { contains: search } },
          ];
        }
      
        const total = await prisma.cobrancasFinanceiras.count({ where });
        const data = await prisma.cobrancasFinanceiras.findMany({
          where,
          include: cobrancaOrigemInclude,
          orderBy: [sanitizeSort(sortBy, order, { fallback: "dataVencimento" }), { id: "asc" }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        });
      
        res.json({
          data: data.map(row => ({ ...row, origens: origensDaCobranca(row) })),
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        });
    }catch (error) {
        console.log(error);
        res.status(500).json({ message: "Internal server error", error });
    }
};
