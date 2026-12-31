import type { CustomData } from '../../helpers/getCustomRequest';
import { prisma } from '../../utils/prisma';
import { installedAppsForAccount } from './profileService';
import { resolveUserPermissions, profileIsCustom, type AccessUser } from './accessPolicy';
import { capabilitiesForRestaurantRoles } from '../restaurante/access';

export async function permissionsForUser(user: AccessUser) {
  if (user.status !== 'ATIVO' || (user.perfilAcessoId != null && (!user.PerfilAcesso || !user.PerfilAcesso.ativo || user.PerfilAcesso.contaId !== user.contaId))) return [];
  const apps = await installedAppsForAccount(user.contaId);
  const permissions = new Set(resolveUserPermissions(user, apps));
  if (!profileIsCustom(user) && user.status === 'ATIVO' && ['usuario', 'vendedor', 'tecnico', 'gerente'].includes(user.permissao)) {
    if (apps.has('restaurante-delivery')) {
      const roles = await prisma.restauranteUsuarioPapel.findMany({ where: { contaId: user.contaId, usuarioId: user.id }, select: { papel: true } });
      for (const capability of capabilitiesForRestaurantRoles(roles.map(role => role.papel))) permissions.add(`restaurante:${capability.toLowerCase()}`);
    }
    if (apps.has('ourives')) {
      const { getOuriveAccess } = await import('../ourive/access');
      const access = await getOuriveAccess({ userId: user.id, contaId: user.contaId } as CustomData);
      for (const capability of access.capabilities) permissions.add(`ourive:${capability.toLowerCase()}`);
    }
  }
  return [...permissions].sort();
}
