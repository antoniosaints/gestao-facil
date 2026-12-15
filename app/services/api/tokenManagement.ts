import type { RequestHandler } from "express";
import { z } from "zod";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { handleError } from "../../utils/handleError";
import { ApiError } from "./policy";

// Mounted behind the same current-administrator guard as creation/revocation.
export function createApiTokenRemoval(remove: (where: { id: string; contaId: number }) => Promise<{ count: number }>): RequestHandler {
  return async (req, res) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const contaId = getCustomRequest(req).customData.contaId;
      const result = await remove({ id, contaId });
      if (!result.count) throw new ApiError(404, "token_not_found", "Token não encontrado nesta conta.");
      res.status(204).end();
    } catch (error) { handleError(res, error); }
  };
}
