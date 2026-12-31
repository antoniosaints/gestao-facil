import { generateAccessProfile } from '../../services/permissions/profileAiService';
import { IaQuotaExcededError } from '../../services/ia/iaUsageService';
import type { Request, Response } from 'express';
import { prisma } from '../../utils/prisma';
import { getCustomRequest } from '../../helpers/getCustomRequest';
import { AccessError, deleteAccessProfile, getProfileOptions, saveAccessProfile } from '../../services/permissions/profileService';
import { sendSessionUpdated } from '../../hooks/contas/socket';

async function actor(req: Request) {
  if (!('perfilAcesso' in prisma)) throw new AccessError(503, 'profile_migration_required', 'A migração dos perfis de acesso precisa ser aplicada antes de usar esta funcionalidade.');
  const { userId, contaId } = getCustomRequest(req).customData;
  const user = await prisma.usuarios.findFirst({ where: { id: userId, contaId, status: 'ATIVO' }, include: { PerfilAcesso: true } });
  if (!user) throw new AccessError(401, 'user_not_found', 'Sessão inválida.');
  return user;
}

function fail(res: Response, error: unknown) {
  if (error instanceof IaQuotaExcededError) return res.status(429).json({ message: error.message, code: 'ia_quota_exceeded' });
  if (error instanceof AccessError) return res.status(error.status).json({ message: error.message, code: error.code });
  if ((error as { code?: string })?.code === 'P2002') return res.status(409).json({ message: 'Já existe um perfil com este nome na sua conta.', code: 'profile_name_taken' });
  console.error('[perfis-acesso]', error);
  return res.status(500).json({ message: 'Não foi possível concluir a operação com o perfil.' });
}

export async function listProfiles(req: Request, res: Response) {
  try { res.json({ data: await getProfileOptions(await actor(req)) }); } catch (error) { fail(res, error); }
}

export async function saveProfile(req: Request, res: Response) {
  try {
    const user = await actor(req);
    const id = req.params.id == null ? undefined : Number(req.params.id);
    if (id != null && (!Number.isSafeInteger(id) || id <= 0)) throw new AccessError(400, 'invalid_profile', 'Perfil inválido.');
    const data = await saveAccessProfile(user, req.body, id);
    await sendSessionUpdated(user.contaId, { reason: 'perfil-acesso-atualizado', perfilAcessoId: data.id });
    res.status(id ? 200 : 201).json({ data, message: 'Perfil salvo com sucesso.' });
  } catch (error) { fail(res, error); }
}

export async function deleteProfile(req: Request, res: Response) {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new AccessError(400, 'invalid_profile', 'Perfil inválido.');
    const user = await actor(req);
    await deleteAccessProfile(user, id);
    await sendSessionUpdated(user.contaId, { reason: 'perfil-acesso-removido', perfilAcessoId: id });
    res.json({ message: 'Perfil excluído com sucesso.' });
  } catch (error) { fail(res, error); }
}

export async function generateProfile(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  try { res.json({ data: await generateAccessProfile(await actor(req), req.body) }); }
  catch (error) { fail(res, error); }
}
