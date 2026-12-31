import { defaultPermissionKeys, filterInstalledPermissions, PERMISSION_BY_KEY } from './catalog';

export type AccessUser = {
  id: number; contaId: number; permissao: string; status: string; superAdmin?: boolean;
  perfilAcessoId?: number | null;
  PerfilAcesso?: { id: number; contaId: number; nome: string; codigoPadrao: string | null; permissoes: unknown; ativo: boolean; versao: number } | null;
};

export function resolveUserPermissions(user: AccessUser, installedApps: ReadonlySet<string>) {
  const profile = user.PerfilAcesso;
  if (user.status !== 'ATIVO' || (user.perfilAcessoId != null && (!profile || profile.id !== user.perfilAcessoId || profile.contaId !== user.contaId || !profile.ativo))) return [];
  if (profile?.codigoPadrao && profile.codigoPadrao !== user.permissao) return [];
  const source = profile?.codigoPadrao || (!profile ? user.permissao : null);
  const keys = source ? defaultPermissionKeys(source) : Array.isArray(profile?.permissoes) ? profile.permissoes.filter((key): key is string => typeof key === 'string') : [];
  return filterInstalledPermissions(keys, installedApps).filter(key => !PERMISSION_BY_KEY.get(key)?.somenteRoot || user.permissao === 'root');
}

export function profileIsCustom(user: Pick<AccessUser, 'id' | 'PerfilAcesso'>) {
  return Boolean(user.PerfilAcesso && !user.PerfilAcesso.codigoPadrao);
}

export function publicUser<T extends Record<string, any>>(user: T) {
  const { senha: _password, tokenVersion: _version, ...safe } = user;
  return safe;
}
