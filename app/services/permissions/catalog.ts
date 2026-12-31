import definitions from './catalog.json';

export type PermissionDefinition = { chave: string; nome: string; nivelLegado: number; somenteRoot: boolean };
export type PermissionModule = { codigo: string; nome: string; appCodigo: string | null; permissoes: PermissionDefinition[] };
export const PERMISSION_MODULES: PermissionModule[] = definitions;
export const PERMISSION_BY_KEY = new Map(PERMISSION_MODULES.flatMap(module => module.permissoes.map(permission => [permission.chave, { ...permission, modulo: module.codigo, appCodigo: module.appCodigo }] as const)));
export const LEGACY_LEVELS: Record<string, number> = { root: 5, admin: 4, gerente: 3, vendedor: 2, tecnico: 2, usuario: 1 };
export const DEFAULT_PROFILES = [
  { codigo: 'root', nome: 'Root', descricao: 'Proprietário da conta. Gerencia usuários e perfis de acesso.' },
  { codigo: 'admin', nome: 'Administrador', descricao: 'Administração dos módulos, cadastros e operações da conta.' },
  { codigo: 'gerente', nome: 'Gerente', descricao: 'Gestão comercial, serviços, financeiro e relatórios.' },
  { codigo: 'vendedor', nome: 'Vendedor', descricao: 'Operações comerciais, clientes, vendas e atendimentos.' },
  { codigo: 'tecnico', nome: 'Técnico', descricao: 'Operações técnicas e atendimentos, conforme os acessos atuais.' },
  { codigo: 'usuario', nome: 'Usuário', descricao: 'Consulta básica dos módulos disponíveis.' },
] as const;

export function defaultPermissionKeys(role: string): string[] {
  const level = LEGACY_LEVELS[role] ?? 0;
  return [...PERMISSION_BY_KEY.values()].filter(permission => permission.nivelLegado <= level && (!permission.somenteRoot || role === 'root')).map(permission => permission.chave);
}

export function installedPermissionCatalog(installedApps: ReadonlySet<string>) {
  return PERMISSION_MODULES.filter(module => !module.appCodigo || installedApps.has(module.appCodigo));
}

export function filterInstalledPermissions(keys: readonly string[], installedApps: ReadonlySet<string>) {
  return [...new Set(keys)].filter(key => {
    const permission = PERMISSION_BY_KEY.get(key);
    return permission && (!permission.appCodigo || installedApps.has(permission.appCodigo));
  });
}

export function validatePermissionKeys(value: unknown, installedApps: ReadonlySet<string>): string[] {
  if (!Array.isArray(value) || value.some(key => typeof key !== 'string') || value.length > PERMISSION_BY_KEY.size) throw new Error('Informe uma lista válida de permissões.');
  const keys = [...new Set<string>(value)];
  for (const key of keys) {
    const permission = PERMISSION_BY_KEY.get(key);
    if (!permission) throw new Error(`Permissão desconhecida: ${key}`);
    if (permission.somenteRoot) throw new Error('A gestão de perfis é exclusiva do usuário root e não pode ser delegada.');
    if (permission.appCodigo && !installedApps.has(permission.appCodigo)) throw new Error('Não é possível conceder permissões de um módulo não instalado.');
  }
  return keys.sort();
}

export function canAssignPermissions(actor: { permissao: string; permissoes: readonly string[] }, assigned: readonly string[]) {
  return actor.permissao === 'root' || assigned.every(permission => actor.permissoes.includes(permission));
}
