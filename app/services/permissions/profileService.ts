import { Prisma } from '../../../generated';
import type { PrismaClient } from '../../../generated/client';
import { prisma } from '../../utils/prisma';
import { DEFAULT_PROFILES, LEGACY_LEVELS, defaultPermissionKeys, installedPermissionCatalog, validatePermissionKeys, canAssignPermissions } from './catalog';
import { resolveUserPermissions, type AccessUser } from './accessPolicy';

export class AccessError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

type ProfileDependencies = { db?: PrismaClient; installedApps?: (contaId: number) => Promise<Set<string>> };

export async function installedAppsForAccount(contaId: number) {
  const links = await prisma.moduloOnConta.findMany({ where: { contaId, Modulos: { status: true } }, select: { status: true, vencimento: true, Modulos: { select: { codigo: true } } } });
  return new Set(links.filter(link => link.status === 'ATIVO' || (link.status === 'CANCELAMENTO_AGENDADO' && link.vencimento > new Date())).map(link => link.Modulos.codigo));
}

export async function ensureDefaultAccessProfiles(contaId: number, db: any = prisma) {
  await db.perfilAcesso.createMany({
    data: DEFAULT_PROFILES.map(profile => ({ contaId, codigoPadrao: profile.codigo, nome: profile.nome, descricao: profile.descricao, permissoes: defaultPermissionKeys(profile.codigo) })),
    skipDuplicates: true,
  });
}

export async function getProfileOptions(user: AccessUser, dependencies: ProfileDependencies = {}) {
  const db = dependencies.db ?? prisma;
  await ensureDefaultAccessProfiles(user.contaId, db);
  const apps = await (dependencies.installedApps ?? installedAppsForAccount)(user.contaId);
  const grants = resolveUserPermissions(user, apps);
  const profiles = await db.perfilAcesso.findMany({ where: { contaId: user.contaId }, include: { _count: { select: { Usuarios: true } } }, orderBy: [{ codigoPadrao: 'desc' }, { nome: 'asc' }] });
  return {
    podeGerenciar: user.permissao === 'root',
    podeGerarComIa: user.permissao === 'root' && apps.has('core-ia') && grants.includes('perfis:criar') && grants.includes('core_ia:conversar'),
    modulos: installedPermissionCatalog(apps),
    perfis: profiles.map(profile => {
      const permissoes = resolveUserPermissions({ ...user, permissao: profile.codigoPadrao || 'admin', perfilAcessoId: profile.id, PerfilAcesso: profile }, apps);
      return { ...profile, permissoes, quantidadeUsuarios: profile._count.Usuarios, podeAtribuir: profile.ativo && profile.codigoPadrao !== 'root' && canAssignPermissions({ permissao: user.permissao, permissoes: grants }, permissoes) };
    }),
  };
}

export async function saveAccessProfile(user: AccessUser, input: unknown, id?: number, dependencies: ProfileDependencies = {}) {
  const db = dependencies.db ?? prisma;
  if (user.permissao !== 'root') throw new AccessError(403, 'root_required', 'Somente o usuário root pode gerenciar perfis de acesso.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AccessError(400, 'invalid_profile', 'Informe os dados do perfil.');
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some(key => !['nome', 'descricao', 'permissoes', 'ativo', 'versao'].includes(key))) throw new AccessError(400, 'invalid_profile_fields', 'O perfil contém campos não permitidos.');
  const nome = typeof body.nome === 'string' ? body.nome.trim() : '';
  const descricao = typeof body.descricao === 'string' ? body.descricao.trim() : '';
  if (!nome || nome.length > 100 || descricao.length > 500 || (body.ativo !== undefined && typeof body.ativo !== 'boolean')) throw new AccessError(400, 'invalid_profile', 'Informe um nome de até 100 caracteres e uma descrição de até 500 caracteres.');
  if (DEFAULT_PROFILES.some(profile => [profile.nome, profile.codigo].some(reserved => reserved.localeCompare(nome, 'pt-BR', { sensitivity: 'base' }) === 0))) throw new AccessError(400, 'reserved_profile_name', 'Este nome é reservado a um perfil padrão.');
  const apps = await (dependencies.installedApps ?? installedAppsForAccount)(user.contaId);
  let permissoes: string[];
  try { permissoes = validatePermissionKeys(body.permissoes, apps); } catch (error) { throw new AccessError(400, 'invalid_permissions', (error as Error).message); }
  return db.$transaction(async tx => {
    const previous = id ? await tx.perfilAcesso.findFirst({ where: { id, contaId: user.contaId } }) : null;
    if (id && !previous) throw new AccessError(404, 'profile_not_found', 'Perfil não encontrado.');
    if (previous?.codigoPadrao) throw new AccessError(403, 'default_profile_immutable', 'Os perfis padrão não podem ser alterados. Crie uma cópia personalizada.');
    if (previous && body.versao !== previous.versao) throw new AccessError(409, 'profile_conflict', 'O perfil foi alterado por outra sessão. Atualize antes de salvar.');
    const data = { nome, descricao: descricao || null, permissoes, ativo: body.ativo === undefined ? true : Boolean(body.ativo) };
    let profile;
    if (previous) {
      const updated = await tx.perfilAcesso.updateMany({ where: { id: previous.id, contaId: user.contaId, versao: previous.versao }, data: { ...data, versao: { increment: 1 } } });
      if (!updated.count) throw new AccessError(409, 'profile_conflict', 'O perfil foi alterado por outra sessão.');
      profile = await tx.perfilAcesso.findFirstOrThrow({ where: { id: previous.id, contaId: user.contaId } });
    } else profile = await tx.perfilAcesso.create({ data: { ...data, contaId: user.contaId } });
    await tx.perfilAcessoAuditoria.create({ data: { contaId: user.contaId, perfilId: profile.id, autorId: user.id, operacao: previous ? 'PERFIL_ALTERADO' : 'PERFIL_CRIADO', antes: previous?.permissoes == null ? Prisma.DbNull : previous.permissoes, depois: permissoes } });
    return profile;
  });
}

export async function deleteAccessProfile(user: AccessUser, id: number, dependencies: ProfileDependencies = {}) {
  const db = dependencies.db ?? prisma;
  if (user.permissao !== 'root') throw new AccessError(403, 'root_required', 'Somente o usuário root pode excluir perfis de acesso.');
  await db.$transaction(async tx => {
    const profile = await tx.perfilAcesso.findFirst({ where: { id, contaId: user.contaId }, include: { _count: { select: { Usuarios: true } } } });
    if (!profile) throw new AccessError(404, 'profile_not_found', 'Perfil não encontrado.');
    if (profile.codigoPadrao) throw new AccessError(403, 'default_profile_immutable', 'Perfis padrão não podem ser excluídos.');
    if (profile._count.Usuarios) throw new AccessError(409, 'profile_in_use', 'Reatribua os usuários deste perfil antes de excluí-lo.');
    await tx.perfilAcessoAuditoria.create({ data: { contaId: user.contaId, perfilId: profile.id, autorId: user.id, operacao: 'PERFIL_EXCLUIDO', antes: profile.permissoes ?? Prisma.DbNull, depois: Prisma.DbNull } });
    await tx.perfilAcesso.delete({ where: { id: profile.id } });
  });
}

export async function resolveAssignedProfile(actor: AccessUser, input: Record<string, unknown>, target?: AccessUser | null, dependencies: ProfileDependencies = {}) {
  const db = dependencies.db ?? prisma;
  if (target?.permissao === 'root') {
    if (actor.id !== target.id && actor.permissao !== 'root') throw new AccessError(403, 'root_protected', 'O usuário root só pode ser alterado pelo próprio root.');
    if (input.status !== undefined && input.status !== 'ATIVO') throw new AccessError(400, 'root_protected', 'O usuário root deve permanecer ativo.');
    return { permissao: 'root' as const, perfilAcessoId: target.perfilAcessoId ?? null };
  }
  await ensureDefaultAccessProfiles(actor.contaId, db);
  const profileId = input.perfilAcessoId ?? (target?.perfilAcessoId && (!input.permissao || input.permissao === target.permissao) ? target.perfilAcessoId : undefined);
  if (input.permissao != null && (typeof input.permissao !== 'string' || !Object.prototype.hasOwnProperty.call(LEGACY_LEVELS, input.permissao))) throw new AccessError(400, 'invalid_profile', 'Perfil padrão inválido.');
  const profile = profileId != null
    ? Number.isSafeInteger(Number(profileId)) && Number(profileId) > 0 ? await db.perfilAcesso.findFirst({ where: { id: Number(profileId), contaId: actor.contaId, ativo: true } }) : null
    : await db.perfilAcesso.findFirst({ where: { contaId: actor.contaId, codigoPadrao: String(input.permissao || target?.permissao || 'usuario') as any, ativo: true } });
  if (!profile) throw new AccessError(400, 'invalid_profile', 'Escolha um perfil ativo pertencente à sua conta.');
  if (profile.codigoPadrao === 'root') throw new AccessError(403, 'root_protected', 'O perfil root é reservado ao proprietário da conta.');
  const apps = await (dependencies.installedApps ?? installedAppsForAccount)(actor.contaId);
  const assigned = resolveUserPermissions({ ...actor, permissao: profile.codigoPadrao || 'admin', perfilAcessoId: profile.id, PerfilAcesso: profile }, apps);
  if (!canAssignPermissions({ permissao: actor.permissao, permissoes: resolveUserPermissions(actor, apps) }, assigned)) throw new AccessError(403, 'privilege_escalation', 'Não é permitido atribuir um perfil com permissões superiores às suas.');
  // O nível legado mantém os controladores antigos compatíveis; a autorização efetiva é o perfil, validado antes de cada rota.
  return { permissao: profile.codigoPadrao || 'admin' as const, perfilAcessoId: profile.id };
}
