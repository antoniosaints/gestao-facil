import type { Request, Response } from "express";
import { z } from "zod";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { hasPermission } from "../../helpers/userPermission";
import { handleError } from "../../utils/handleError";
import { financialDateKey } from "../../helpers/financialDate";
import { detalhesCategoriaFinanceira } from "../../services/financeiro/categoriaDetalhesService";

export async function getCategoriaDetalhes(req: Request, res: Response): Promise<void> {
  try {
    const usuario = getCustomRequest(req).customData;
    if (!await hasPermission(usuario, 2)) {
      res.status(403).json({ message: "Sem permissão para consultar o financeiro." });
      return;
    }
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const query = z.object({
      ano: z.coerce.number().int().min(2000).max(2100).default(Number(financialDateKey(new Date()).slice(0, 4))),
      incluirSubcategorias: z.enum(["true", "false"]).default("true").transform(value => value === "true"),
    }).parse(req.query);
    const data = await detalhesCategoriaFinanceira(usuario.contaId, id, query.ano, query.incluirSubcategorias);
    res.json({ data });
  } catch (error) { handleError(res, error); }
}
