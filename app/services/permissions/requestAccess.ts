import { financialFieldPermissions } from './businessFields';
import manifest from './routes.json';
import { requestedPermission, type PermissionRule } from './routePolicy';

const registeredRoutes = manifest.map(route => ({
  ...route,
  score: route.path.replace(/:[A-Za-z0-9_]+/g, '').length,
  pattern: new RegExp(`^${route.path.split('/').map(segment => segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/')}/?$`, 'i'),
})).sort((a, b) => b.score - a.score);

export function getRequestPermission(method: string, url: string): PermissionRule | null {
  const path = url.split('?')[0];
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return registeredRoutes.find(route => (route.method === verb || route.method === 'ALL') && route.pattern.test(path))?.rule as PermissionRule | undefined || null;
}

export function authorizeRequest(input: {
  method: string; url: string; body?: unknown;
  user: { permissao: string; superAdmin?: boolean; status: string; contaStatus: string; permissoes: readonly string[]; impersonacao?: unknown };
}) {
  const rule = getRequestPermission(input.method, input.url);
  if (!rule || input.user.status !== 'ATIVO') return { allowed: false, permission: null };
  if (rule.platformOnly) return { allowed: Boolean(input.user.superAdmin && !input.user.impersonacao), permission: 'plataforma:administrar' };
  if (rule.selfService) return { allowed: true, permission: 'sessao:propria' };
  const permission = requestedPermission(rule, input.body, new URL(input.url, 'http://local').searchParams.get('id'));
  const bodyRequired = permission === 'financeiro:lancar_financeiro' ? financialFieldPermissions(input.body) : [];
  const body = input.body && typeof input.body === 'object' ? input.body as Record<string, unknown> : {};
  if (input.method.toUpperCase() === 'PATCH' && /\/whatsapp\/conversas\/[^/]+(?:\?|$)/.test(input.url)) {
    if ('atendenteId' in body || 'setor' in body || 'fila' in body) bodyRequired.push('atendimento:transferir');
    if ('status' in body) bodyRequired.push('atendimento:finalizar');
  }
  const missing = [...(rule.requires ?? []), ...bodyRequired].find(key => !input.user.permissoes.includes(key));
  if (missing) return { allowed: false, permission: missing };
  const allowed = (input.user.contaStatus === 'ATIVO' || rule.allowInactiveAccount === true) && (!rule.rootOnly || input.user.permissao === 'root') && Boolean(permission && input.user.permissoes.includes(permission));
  return { allowed, permission: permission ?? null };
}
