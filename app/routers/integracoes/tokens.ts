import { Router } from "express";
import { authenticateJWT } from "../../middlewares/auth";
import { createApiAdminGuard } from "../../middlewares/apiToken";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { prisma } from "../../utils/prisma";
import { handleError } from "../../utils/handleError";
import { contaHasActiveModule } from "../../services/contas/storeModulesService";
import { API_SCOPES, API_SCOPE_LABELS, ApiError, createTokenSchema, generateApiToken, paginationSchema } from "../../services/api/policy";
import { z } from "zod";
import { createApiTokenRemoval } from "../../services/api/tokenManagement";

import { canUseApiScope } from "../../services/permissions/apiScopes";

const publicTokenSelect = {
  id: true, nome: true, prefixo: true, permissoes: true, inicioEm: true,
  expiraEm: true, revogadoEm: true, ultimoUsoEm: true, createdAt: true,
} as const;

export const requireApiAdmin = createApiAdminGuard((contaId, userId) => prisma.usuarios.findFirst({
  where: { id: userId, contaId }, select: { contaId: true, status: true, permissao: true, Contas: { select: { status: true } } },
}));

export const routerApiTokens = Router();
routerApiTokens.use(authenticateJWT, requireApiAdmin);
routerApiTokens.get("/", async (req, res) => {
  try {
    const contaId = getCustomRequest(req).customData.contaId;
    const { page, pageSize, search } = paginationSchema.parse({ page: req.query.page, pageSize: req.query.pageSize, search: req.query.search });
    const where = { contaId, ...(search ? { nome: { contains: search } } : {}) };
    const [data, total] = await Promise.all([
      prisma.apiToken.findMany({ where, select: publicTokenSelect, orderBy: { createdAt: "desc" }, take: pageSize, skip: (page - 1) * pageSize }),
      prisma.apiToken.count({ where }),
    ]);
    res.json({ data, page, pageSize, total, totalPages: Math.ceil(total / pageSize), permissoes: API_SCOPES.filter(scope => canUseApiScope(getCustomRequest(req).customData.permissoes ?? [], scope)).map(codigo => ({ codigo, nome: API_SCOPE_LABELS[codigo] })) });
  } catch (error) { handleError(res, error); }
});
routerApiTokens.post("/", async (req, res) => {
  try {
    const custom = getCustomRequest(req).customData;
    if (!(await contaHasActiveModule(custom.contaId, "api"))) throw new ApiError(403, "api_module_inactive", "Ative o app API para criar tokens.");
    const data = createTokenSchema.parse(req.body);
    if (data.permissoes.some(scope => !canUseApiScope(custom.permissoes ?? [], scope))) throw new ApiError(403, 'scope_not_assignable', 'Não é permitido conceder a um token ações fora do seu perfil.');
    const credential = generateApiToken();
    const record = await prisma.apiToken.create({
      data: {
        contaId: custom.contaId, criadoPorId: custom.userId, nome: data.nome,
        hash: credential.hash, prefixo: credential.prefixo, permissoes: data.permissoes,
        inicioEm: data.inicioEm ? new Date(data.inicioEm) : new Date(), expiraEm: new Date(data.expiraEm),
      }, select: publicTokenSelect,
    });
    res.status(201).json({ data: record, token: credential.token });
  } catch (error) { handleError(res, error); }
});
routerApiTokens.delete("/:id", async (req, res) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const contaId = getCustomRequest(req).customData.contaId;
    const result = await prisma.apiToken.updateMany({ where: { id, contaId, revogadoEm: null }, data: { revogadoEm: new Date() } });
    if (!result.count && !(await prisma.apiToken.findFirst({ where: { id, contaId }, select: { id: true } }))) throw new ApiError(404, "token_not_found", "Token não encontrado nesta conta.");
    res.status(204).end();
  } catch (error) { handleError(res, error); }
});
routerApiTokens.delete("/:id/excluir", createApiTokenRemoval(where => prisma.apiToken.deleteMany({ where })));
