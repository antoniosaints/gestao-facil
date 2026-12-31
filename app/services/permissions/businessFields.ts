import type { CustomData } from '../../helpers/getCustomRequest';

export function financialFieldPermissions(input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const body = input as Record<string, any>;
  const required: string[] = [];
  if (body.lancamentoEfetivado || body.pago || body.status === 'PAGO' || Number(body.valorEntrada) > 0) required.push('financeiro:efetivar_financeiro');
  if (body.ignorado) required.push('financeiro:ignorar_financeiro');
  if (body.cartaoCreditoId != null) required.push('cartoes:vincular_lancamentos');
  if (body.modalidade === 'RECORRENTE') required.push('financeiro:gerenciar_recorrencias');
  return required;
}
export function assertFieldPermissions(session: Pick<CustomData, 'permissoes'>, required: readonly string[]) {
  if (!session.permissoes) return; // Operações automáticas internas não possuem um usuário solicitante.
  const missing = required.find(key => !session.permissoes!.includes(key));
  if (missing) throw Object.assign(new Error('Você não possui permissão para esta ação.'), { status: 403, code: 'permission_denied', permissao: missing });
}
export function assertResponsiblePermission(session: CustomData, module: 'vendas' | 'servicos', newOwner: number | null | undefined, previousOwner?: number | null) {
  if (newOwner == null || newOwner === session.userId || newOwner === previousOwner) return;
  assertFieldPermissions(session, [module === 'vendas' ? 'vendas:atribuir_vendedor' : 'servicos:atribuir_tecnico']);
}
