import type { RequestHandler, Response } from "express";
import type { ApiRequest } from "../../middlewares/apiToken";
import { endOfDay, endOfMonth, startOfDay, startOfMonth } from "../../helpers/financialDate";
import { handleError } from "../../utils/handleError";
import { apiDreQuerySchema } from "./schemas";

export function resolveApiDreQuery(query: unknown, now = new Date()) {
  const { modelo, inicio, fim } = apiDreQuerySchema.parse(query);
  return {
    modelo,
    periodo: inicio && fim
      ? { inicio: startOfDay(inicio), fim: endOfDay(fim) }
      : { inicio: startOfMonth(now), fim: endOfMonth(now) },
  };
}

type DreExporter = (contaId: number, periodo: { inicio: Date; fim: Date }, res: Response) => Promise<void>;

/** A autenticação e o escopo financeiro:ler devem preceder este handler. */
export function createApiDreExport(exporters: Record<1 | 2, DreExporter>, now = () => new Date()): RequestHandler {
  return async (req, res) => {
    try {
      const { modelo, periodo } = resolveApiDreQuery(req.query, now());
      await exporters[modelo]((req as ApiRequest).apiToken.contaId, periodo, res);
    } catch (error) {
      // Um PDF parcialmente transmitido não pode receber uma resposta JSON.
      if (res.headersSent) res.destroy(error instanceof Error ? error : undefined);
      else handleError(res, error);
    }
  };
}
