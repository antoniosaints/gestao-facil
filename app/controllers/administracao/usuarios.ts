import { publicUser } from '../../services/permissions/accessPolicy';
import { permissionsForUser } from '../../services/permissions/userAccess';
import { AccessError, ensureDefaultAccessProfiles, resolveAssignedProfile } from '../../services/permissions/profileService';
import { Request, Response } from "express";
import { prisma } from "../../utils/prisma";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { Prisma } from "../../../generated";
import { isAccountOverdue } from "../../routers/web";
import { handleError } from "../../utils/handleError";
import { ResponseHandler } from "../../utils/response";
import { hasPermission } from "../../helpers/userPermission";
import { redisConnecion } from "../../utils/redis";
import { getUserSessionCacheKey, refreshUserSessionCache } from "../../services/session/accountSessionCacheService";
import { sendSessionUpdated } from "../../hooks/contas/socket";
import { hashPassword, verifyPassword } from "../../services/auth/passwordService";

export const getMinhaConexao = async (req: Request, res: Response): Promise<any> => {
  try {
    const custom = getCustomRequest(req).customData;
    const include = 'perfilAcesso' in prisma ? { PerfilAcesso: true as const } : {};
    let usuario = await prisma.usuarios.findFirstOrThrow({ where: { id: custom.userId, contaId: custom.contaId }, include });
    if ('perfilAcesso' in prisma && !usuario.perfilAcessoId) {
      await ensureDefaultAccessProfiles(custom.contaId);
      const profile = await prisma.perfilAcesso.findFirst({ where: { contaId: custom.contaId, codigoPadrao: usuario.permissao } });
      if (profile) {
        await prisma.usuarios.updateMany({ where: { id: usuario.id, contaId: custom.contaId, perfilAcessoId: null }, data: { perfilAcessoId: profile.id } });
        usuario = await prisma.usuarios.findFirstOrThrow({ where: { id: usuario.id, contaId: custom.contaId }, include });
      }
    }
    return res.json({ status: 'success', data: {
      ...publicUser(usuario), permissoesEfetivas: custom.permissoes || [],
      perfilPersonalizado: Boolean(custom.perfilPersonalizado), _suporte: custom.impersonacao ?? null,
    } });
  } catch (error) { return handleError(res, error); }
};

export const tableUsuarios = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData;

  if (await isAccountOverdue(req))
    return res.status(404).json({
      message: "Conta inativa ou bloqueada, verifique seu plano",
    });

  const page = parseInt(req.query.page as string) || 1;
  const pageSize = parseInt(req.query.pageSize as string) || 10;
  const search = (req.query.search as string) || "";
  const sortBy = (req.query.sortBy as string) || "id";
  const order = req.query.order || "asc";

  const where: Prisma.UsuariosWhereInput = {
    contaId: customData.contaId,
  };
  if (search) {
    where.OR = [{ nome: { contains: search } }];
  }

  const total = await prisma.usuarios.count({ where });
  const data = await prisma.usuarios.findMany({
    include: 'perfilAcesso' in prisma ? { PerfilAcesso: true } : {},
    where,
    orderBy: { [sortBy]: order },
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  res.json({
    data: data.map(publicUser),
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  });
};


export const toggleModeGerencial = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const usuario = await prisma.usuarios.findUniqueOrThrow({
    where: {
      id: customData.userId,
      contaId: customData.contaId,
    },
  });

  if (usuario.superAdmin) {
    await prisma.usuarios.update({
      where: {
        id: customData.userId,
        contaId: customData.contaId,
      },
      data: {
        gerencialMode: !usuario.gerencialMode,
      },
    });
    await refreshUserSessionCache(customData.contaId, customData.userId);
    await sendSessionUpdated(customData.contaId, {
      reason: "modo-gerencial-atualizado",
      contaId: customData.contaId,
      userId: customData.userId,
    });
    return res.json({ status: "success" });
  } else {
    return res
      .status(403)
      .json({
        message: "Usuário não tem permissão para alterar o modo gerencial",
      });
  }
};

export const deleteUsuario = async (
  req: Request,
  res: Response
): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  if (await isAccountOverdue(req))
    return ResponseHandler(res, "Conta inativa ou bloqueada!", null, 404);

  if (!(await hasPermission(customData, 4))) {
    return ResponseHandler(res, "Nível de permissão insuficiente!", null, 403);
  }

  try {
    const userRoot = await prisma.usuarios.findFirst({
      where: {
        id: Number(req.params.id),
        contaId: customData.contaId,
      },
    });

    if (userRoot?.permissao === "root") {
      return ResponseHandler(
        res,
        "Usuário root nao pode ser deletado!",
        null,
        400
      );
    }
    await prisma.usuarios.delete({
      where: {
        id: Number(req.params.id),
        contaId: customData.contaId,
      },
    });
    await redisConnecion.del(getUserSessionCacheKey(Number(req.params.id), customData.contaId));
    await sendSessionUpdated(customData.contaId, {
      reason: "usuario-removido",
      contaId: customData.contaId,
      userId: Number(req.params.id),
    });
    return ResponseHandler(res, "Usuário deletado com sucesso!");
  } catch (error) {
    handleError(res, error);
  }
};

export const listagemMobileUsuarios = async (
  req: Request,
  res: Response
): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const {
    search = undefined,
    limit = "10",
    page = "1",
  } = req.query as { search: string; limit: string; page: string };

  try {
    const model = prisma.usuarios;

    const where: Prisma.UsuariosWhereInput = { contaId: customData.contaId };
    if (search) {
      where.OR = [
        { nome: { contains: search } },
        { email: { contains: search } },
      ];
    }

    const take = Number(limit);
    const skip = (Number(page) - 1) * take;

    const [data, total] = await Promise.all([
      model.findMany({
        include: 'perfilAcesso' in prisma ? { PerfilAcesso: true } : {},
        where,
        skip,
        take,
        orderBy: { createdAt: "asc" },
      }),
      model.count({ where }),
    ]);

    const totalPages = Math.ceil(total / take);

    res.json({
      data: data.map(publicUser),
      pagination: {
        total,
        page: Number(page),
        limit: take,
        totalPages,
      },
    });
  } catch (err: any) {
    res.status(500).json({ message: err.message || "Erro ao buscar os dados" });
  }
};

export const saveUsuario = async (req: Request, res: Response): Promise<any> => {
  try {
    const custom = getCustomRequest(req).customData;
    if (await isAccountOverdue(req)) return ResponseHandler(res, 'Conta inativa ou bloqueada!', null, 404);
    if (!('perfilAcesso' in prisma)) throw new AccessError(503, 'profile_migration_required', 'A migração dos perfis de acesso precisa ser aplicada.');
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AccessError(400, 'invalid_user', 'Informe os dados do usuário.');
    if (Object.keys(body).some(key => !['id', 'nome', 'email', 'senha', 'permissao', 'perfilAcessoId', 'status', 'telefone', 'biografia', 'endereco', 'emailReceiver', 'pushReceiver'].includes(key))) throw new AccessError(400, 'invalid_user_fields', 'O usuário contém campos não permitidos.');
    const id = body.id == null ? undefined : Number(body.id);
    if (id != null && (!Number.isSafeInteger(id) || id <= 0)) throw new AccessError(400, 'invalid_user', 'Usuário inválido.');
    const actor = await prisma.usuarios.findFirstOrThrow({ where: { id: custom.userId, contaId: custom.contaId, status: 'ATIVO' }, include: { PerfilAcesso: true } });
    const permissions = await permissionsForUser(actor);
    if (!permissions.includes(id ? 'usuarios:editar' : 'usuarios:criar')) throw new AccessError(403, 'permission_denied', 'Você não pode realizar esta ação com usuários.');
    const previous = id ? await prisma.usuarios.findFirst({ where: { id, contaId: custom.contaId }, include: { PerfilAcesso: true } }) : null;
    if (id && !previous) throw new AccessError(404, 'user_not_found', 'Usuário não encontrado nesta conta.');
    const profile = await resolveAssignedProfile(actor, body, previous);
    if ((!previous || previous.perfilAcessoId !== profile.perfilAcessoId) && actor.permissao !== 'root' && !permissions.includes('usuarios:atribuir_perfil')) throw new AccessError(403, 'permission_denied', 'Você não pode atribuir perfis de acesso.');
    const nome = typeof body.nome === 'string' ? body.nome.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!nome || nome.length > 191 || email.length > 191 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AccessError(400, 'invalid_user', 'Informe nome e e-mail válidos.');
    const status = body.status ?? previous?.status ?? 'ATIVO';
    if (!['ATIVO', 'INATIVO', 'BLOQUEADO'].includes(status)) throw new AccessError(400, 'invalid_user', 'Status inválido.');
    const hasPassword = body.senha != null && body.senha !== '';
    if ((!previous && !hasPassword) || (hasPassword && (typeof body.senha !== 'string' || body.senha.length < 8 || Buffer.byteLength(body.senha, 'utf8') > 72))) throw new AccessError(400, 'invalid_password', 'Informe uma senha com no mínimo 8 caracteres e até 72 bytes.');
    const senha = hasPassword ? await hashPassword(body.senha) : previous!.senha;
    const data = await prisma.$transaction(async tx => {
      const payload = { nome, email, status, ...profile, senha,
        emailReceiver: typeof body.emailReceiver === 'boolean' ? body.emailReceiver : previous?.emailReceiver,
        pushReceiver: typeof body.pushReceiver === 'boolean' ? body.pushReceiver : previous?.pushReceiver,
        biografia: typeof body.biografia === 'string' ? body.biografia : previous?.biografia,
        telefone: typeof body.telefone === 'string' ? body.telefone : previous?.telefone,
        endereco: typeof body.endereco === 'string' ? body.endereco : previous?.endereco,
      };
      let user;
      if (previous) {
        const updated = await tx.usuarios.updateMany({ where: { id: previous.id, contaId: custom.contaId }, data: { ...payload, tokenVersion: hasPassword ? { increment: 1 } : undefined } });
        if (!updated.count) throw new AccessError(404, 'user_not_found', 'Usuário não encontrado.');
        user = await tx.usuarios.findFirstOrThrow({ where: { id: previous.id, contaId: custom.contaId }, include: { PerfilAcesso: true } });
      } else user = await tx.usuarios.create({ data: { ...payload, contaId: custom.contaId }, include: { PerfilAcesso: true } });
      if (!previous || previous.perfilAcessoId !== user.perfilAcessoId || previous.status !== user.status) await tx.perfilAcessoAuditoria.create({ data: {
        contaId: custom.contaId, autorId: actor.id, usuarioId: user.id, perfilId: user.perfilAcessoId,
        operacao: previous ? 'USUARIO_ACESSO_ALTERADO' : 'USUARIO_CRIADO',
        antes: previous ? { perfilAcessoId: previous.perfilAcessoId, permissao: previous.permissao, status: previous.status } : Prisma.DbNull,
        depois: { perfilAcessoId: user.perfilAcessoId, permissao: user.permissao, status: user.status },
      } });
      return user;
    });
    await refreshUserSessionCache(custom.contaId, data.id);
    await sendSessionUpdated(custom.contaId, { reason: id ? 'usuario-atualizado' : 'usuario-criado', contaId: custom.contaId, userId: data.id });
    return ResponseHandler(res, id ? 'Usuário atualizado com sucesso.' : 'Usuário criado com sucesso.', publicUser(data), id ? 200 : 201);
  } catch (error) {
    if (error instanceof AccessError) return res.status(error.status).json({ message: error.message, code: error.code });
    return handleError(res, error);
  }
};

export const updatePerfil = async (req: Request, res: Response): Promise<any> => {
  try {
    const { contaId, userId } = getCustomRequest(req).customData;
    const { nome, biografia, telefone, endereco, profile } = req.body;
    const data = await prisma.usuarios.update({
      where: {
        id: Number(userId),
        contaId,
      },
      data: {
        nome,
        biografia,
        telefone,
        endereco,
        profile,
      },
    });
    await refreshUserSessionCache(contaId, Number(userId));
    await sendSessionUpdated(contaId, {
      reason: "perfil-atualizado",
      contaId,
      userId: Number(userId),
    });
    return ResponseHandler(res, "Perfil atualizado com sucesso", publicUser(data), 200);
  } catch (error) {
    handleError(res, error);
  }
}

export const updateSenha = async (req: Request, res: Response): Promise<any> => {
  try {
    const { contaId, userId } = getCustomRequest(req).customData;
    const { senhaAtual, novaSenha, confirmarSenha } = req.body;

    if (!senhaAtual || !novaSenha || !confirmarSenha) {
      return ResponseHandler(res, "Preencha a senha atual, a nova senha e a confirmação.", null, 400);
    }

    if (novaSenha.length < 6) {
      return ResponseHandler(res, "A nova senha deve ter pelo menos 6 caracteres.", null, 400);
    }

    if (novaSenha !== confirmarSenha) {
      return ResponseHandler(res, "A nova senha e a confirmação não conferem.", null, 400);
    }

    if (senhaAtual === novaSenha) {
      return ResponseHandler(res, "A nova senha precisa ser diferente da senha atual.", null, 400);
    }

    const usuario = await prisma.usuarios.findUniqueOrThrow({
      where: {
        id: Number(userId),
        contaId,
      },
    });

    if (!(await verifyPassword(senhaAtual, usuario.senha))) {
      return ResponseHandler(res, "A senha atual informada está incorreta.", null, 400);
    }

    await prisma.usuarios.update({
      where: {
        id: Number(userId),
        contaId,
      },
      data: {
        senha: await hashPassword(novaSenha),
        tokenVersion: { increment: 1 },
      },
    });

    await refreshUserSessionCache(contaId, Number(userId));
    await sendSessionUpdated(contaId, {
      reason: "senha-atualizada",
      contaId,
      userId: Number(userId),
    });

    return ResponseHandler(res, "Senha atualizada com sucesso.", null, 200);
  } catch (error) {
    handleError(res, error);
  }
}

export const getUsuario = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const { id } = req.params;
  try {
    const data = await prisma.usuarios.findFirst({
      include: 'perfilAcesso' in prisma ? { PerfilAcesso: true } : {},
      where: {
        id: Number(id),
        contaId: customData.contaId,
      },
    });
    ResponseHandler(res, "Usuário encontrado", data ? publicUser(data) : null, 200);
  } catch (error) {
    handleError(res, error);
  }
};
