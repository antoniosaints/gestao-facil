import { LEGACY_LEVELS } from './catalog';

/** Compatibilidade exclusiva dos controladores que já passaram pela ação da rota. */
export function legacyPermissionAllows(
  user: { permissao: string; status: string; contaId: number; superAdmin?: boolean },
  session: { contaId: number; perfilPersonalizado?: boolean; permissaoValidada?: string },
  required: number,
) {
  if (user.status !== 'ATIVO' || user.contaId !== session.contaId || !Number.isFinite(required)) return false;
  if (session.perfilPersonalizado) {
    if (!session.permissaoValidada || session.permissaoValidada === 'sessao:propria') return false;
    return required < 100 || Boolean(user.superAdmin && required <= 100);
  }
  return (user.superAdmin ? 100 : LEGACY_LEVELS[user.permissao] ?? 0) >= required;
}
