import { Request, Response, NextFunction } from 'express';
import { JwtUtil } from '../utils/jwt';
import { prisma } from '../utils/prisma';
import { CustomData } from '../helpers/getCustomRequest';
import { permissionsForUser } from '../services/permissions/userAccess';
import { profileIsCustom } from '../services/permissions/accessPolicy';
import { authorizeRequest } from '../services/permissions/requestAccess';

type AuthDependencies = {
  verify: (token: string) => any;
  findUser: (userId: number) => Promise<any>;
  findSupportSession: (id: number) => Promise<any>;
  permissions: typeof permissionsForUser;
};

export function createJwtAuthentication(overrides: Partial<AuthDependencies> = {}) {
  const dependencies: AuthDependencies = {
    verify: token => JwtUtil.verify(token),
    findUser: id => prisma.usuarios.findUnique({ where: { id }, include: { Contas: true, ...('perfilAcesso' in prisma ? { PerfilAcesso: true as const } : {}) } }),
    findSupportSession: id => prisma.acessoSuporteLog.findUnique({ where: { id } }),
    permissions: permissionsForUser, ...overrides,
  };
  return async (req: Request, res: Response, next: NextFunction): Promise<any> => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ status: 401, message: 'Token não fornecido', title: 'Não autorizado' });
  try {
    const decoded = dependencies.verify(authHeader.slice(7));
    if (!decoded) return res.status(401).json({ status: 401, message: 'Token inválido ou expirado', title: 'Acesso negado' });
    const userId = Number(decoded.id), contaId = Number(decoded.contaId);
    if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(contaId) || contaId <= 0) return res.status(401).json({ message: 'Sessão inválida.' });
    let impersonacao: CustomData['impersonacao'];
    if (decoded.imp === true) {
      const sessaoId = Number(decoded.impSessao);
      const sessao = Number.isSafeInteger(sessaoId) ? await dependencies.findSupportSession(sessaoId) : null;
      if (!sessao || sessao.encerradoEm || sessao.expiraEm <= new Date() || sessao.contaId !== decoded.contaId || sessao.usuarioAlvoId !== decoded.id || sessao.superAdminId !== decoded.impBy) {
        return res.status(401).json({ status: 401, supportEnded: true, message: 'Sessão de suporte encerrada ou expirada', title: 'Acesso negado' });
      }
      impersonacao = { sessaoId: sessao.id, superAdminId: sessao.superAdminId };
    }
    const user = await dependencies.findUser(userId);
    if (!user || user.contaId !== contaId || user.status !== 'ATIVO') return res.status(401).json({ status: 401, message: 'Usuário inativo ou sessão inválida', title: 'Não autorizado' });
    if (!impersonacao && (user.tokenVersion ?? 0) !== (decoded.tv ?? 0)) return res.status(401).json({ status: 401, sessionRevoked: true, message: 'Sessão expirada, faça login novamente', title: 'Acesso negado' });
    const permissoes = await dependencies.permissions(user);
    const custom: CustomData = {
      userId: user.id, email: user.email, permissao: user.permissao, contaId: user.contaId,
      contaStatus: user.Contas.status, superAdmin: Boolean(user.superAdmin), impersonacao,
      perfilAcessoId: 'perfilAcessoId' in user ? user.perfilAcessoId as number | null : null,
      perfilPersonalizado: profileIsCustom(user), permissoes,
    };
    const authorization = authorizeRequest({ method: req.method, url: req.originalUrl, body: req.body,
      user: { ...custom, status: user.status, permissoes } });
    if (!authorization.allowed) return res.status(403).json({ status: 403, code: 'permission_denied', message: 'Você não possui permissão para esta ação.', permissao: authorization.permission });
    custom.permissaoValidada = authorization.permission ?? undefined;
    (req as Request & { customData: CustomData }).customData = custom;
    next();
  } catch (error) {
    if ((error as { name?: string })?.name === 'JsonWebTokenError' || (error as { name?: string })?.name === 'TokenExpiredError') return res.status(401).json({ status: 401, message: 'Token inválido ou expirado', title: 'Acesso negado' });
    console.error('[auth] Não foi possível validar a sessão e suas permissões.', error);
    return res.status(503).json({ status: 503, message: 'Não foi possível validar suas permissões. Tente novamente.', code: 'authorization_unavailable' });
  }
  };
}

export const authenticateJWT = createJwtAuthentication();
