import { prisma } from "../../utils/prisma";
import { createCoreIaAccess } from "./coreIaAccessPolicy";

// Read current database state on each security boundary; never trust the JWT
// role, browser menu flags, or the access snapshot from proposal time.
export const coreIaAccess = createCoreIaAccess(async (request) => {
  const [user, settings, modules] = await Promise.all([
    prisma.usuarios.findFirst({
      where: { id: request.userId, contaId: request.contaId },
      select: {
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
    user,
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
