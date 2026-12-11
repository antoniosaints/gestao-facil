import type { Request, RequestHandler } from "express";
import { getCustomRequest } from "../helpers/getCustomRequest";
import { ApiError, assertApiToken, assertScope, readBearer, tokenHash, type ApiScope, type TokenRecord } from "../services/api/policy";
import { handleError } from "../utils/handleError";

export type ApiRequest = Request & { apiToken: TokenRecord };
export function createApiAdminGuard(findUser: (contaId: number, userId: number) => Promise<{
  contaId: number; status: string; permissao: string; Contas: { status: string };
} | null>): RequestHandler {
  return async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const custom = getCustomRequest(req).customData;
      if (!custom) throw new ApiError(401, "login_required", "Necessário efetuar login.");
      if (custom.impersonacao) throw new ApiError(403, "api_admin_required", "O gerenciamento de tokens não está disponível em sessão de suporte.");
      const user = await findUser(custom.contaId, custom.userId);
      if (!user || user.contaId !== custom.contaId || user.status !== "ATIVO" || user.Contas.status !== "ATIVO" || !["root", "admin"].includes(user.permissao)) {
        throw new ApiError(403, "api_admin_required", "Somente o administrador de uma conta ativa pode gerenciar tokens de API.");
      }
      next();
    } catch (error) { handleError(res, error); }
  };
}
export function createApiAuthentication(deps: {
  findToken: (hash: string) => Promise<TokenRecord | null>;
  activeModule: (contaId: number) => Promise<boolean>;
  touch: (id: string) => Promise<unknown>;
}): RequestHandler {
  return async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const token = assertApiToken(await deps.findToken(tokenHash(readBearer(req.headers.authorization))));
      if (!(await deps.activeModule(token.contaId))) throw new ApiError(403, "api_module_inactive", "O app API precisa estar ativo nesta conta.");
      (req as ApiRequest).apiToken = token;
      getCustomRequest(req).customData = {
        userId: token.criadoPorId, contaId: token.contaId, email: token.CriadoPor.email,
        permissao: token.CriadoPor.permissao, contaStatus: token.Conta.status,
      };
      await deps.touch(token.id);
      next();
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 401) res.setHeader("WWW-Authenticate", 'Bearer realm="Gestão Fácil API"');
        handleError(res, error);
      } else {
        handleError(res, new ApiError(503, "api_auth_unavailable", "Não foi possível verificar o token. Tente novamente."));
      }
    }
  };
}
export function requireApiScope(scope: ApiScope): RequestHandler {
  return (req, res, next) => {
    try { assertScope((req as ApiRequest).apiToken, scope); next(); }
    catch (error) { handleError(res, error); }
  };
}
