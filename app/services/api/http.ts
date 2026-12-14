import type { RequestHandler } from "express";
import type { ApiRequest } from "../../middlewares/apiToken";
import { handleError } from "../../utils/handleError";
import { sendFinanceiroUpdated } from "../../hooks/financeiro/socket";
import { sendUpdateTable } from "../../hooks/vendas/socket";
import { ApiError } from "./policy";

export function apiDomainError(error: unknown) {
  if (error instanceof Error && error.constructor === Error) {
    if (/estoque suficiente|[Ee]stoque insuficiente|não permite saídas|não permite entradas|nao controla estoque/.test(error.message)) return new ApiError(409, "stock_unavailable", error.message);
    if (/desconto não pode superar|quantidade dos itens.*inteira|quantidade positiva/.test(error.message)) return new ApiError(422, "invalid_sale", error.message);
  }
  return error;
}

export const endpoint = (work: (req: ApiRequest, res: Parameters<RequestHandler>[1]) => Promise<unknown>): RequestHandler =>
  async (req, res) => { try { await work(req as ApiRequest, res); } catch (error) { handleError(res, apiDomainError(error)); } };
export const account = (req: ApiRequest) => req.apiToken.contaId;
/** Uma falha no socket não transforma uma operação confirmada em HTTP 500. */
export function notifyFinanceiroApi(contaId: number, body: Record<string, unknown>) {
  try { sendFinanceiroUpdated(contaId, body); } catch { console.warn("[api] Falha ao atualizar o financeiro em tempo real."); }
  try { void sendUpdateTable(contaId).catch(() => console.warn("[api] Falha ao atualizar vendas em tempo real.")); } catch { console.warn("[api] Falha ao atualizar vendas em tempo real."); }
}
