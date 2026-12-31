import { prisma } from "../../utils/prisma";
import { createCoreIaAccess } from "./coreIaAccessPolicy";
import { profileIsCustom, resolveUserPermissions } from '../permissions/accessPolicy';

// Read current database state on each security boundary; never trust the JWT
// role, browser menu flags, or the access snapshot from proposal time.
export const coreIaAccess = createCoreIaAccess(async (request) => {
  const [user, settings, modules] = await Promise.all([
    prisma.usuarios.findFirst({
      where: { id: request.userId, contaId: request.contaId },
      select: {
        ...('perfilAcesso' in prisma ? { perfilAcessoId: true, PerfilAcesso: true } : {}),
        id: true,
        contaId: true,
        permissao: true,
        superAdmin: true,
        status: true,
        Contas: { select: { status: true } },
      },
    }),
    prisma.parametrosConta.findUnique({
      where: { contaId: request.contaId },
      select: { menusVisiveis: true },
    }),
    prisma.moduloOnConta.findMany({
      where: { contaId: request.contaId },
      select: {
        status: true,
        vencimento: true,
        Modulos: { select: { codigo: true, status: true } },
      },
    }),
  ]);
  if (!user) return null;
  return {
    user: { ...user, customProfile: profileIsCustom(user), permissions: resolveUserPermissions(user, new Set(modules.filter(module => module.Modulos.status && (module.status === 'ATIVO' || (module.status === 'CANCELAMENTO_AGENDADO' && module.vencimento > new Date()))).map(module => module.Modulos.codigo))) },
    accountStatus: user.Contas.status,
    menus: settings?.menusVisiveis ?? null,
    modules: modules.map((module) => ({
      code: module.Modulos.codigo,
      enabled: module.Modulos.status,
      status: module.status,
      expiresAt: module.vencimento,
    })),
  };
});
