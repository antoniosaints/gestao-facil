import type { ApiScope } from '../api/policy';

export const API_SCOPE_PERMISSIONS: Record<ApiScope, string[]> = {
  'produtos:ler': ['produtos:visualizar'], 'produtos:criar': ['produtos:criar'],
  'produtos:editar': ['produtos:editar'], 'produtos:estoque': ['produtos:repor_estoque', 'produtos:descartar_estoque'],
  'vendas:ler': ['vendas:visualizar'], 'vendas:criar': ['vendas:criar'],
  'financeiro:ler': ['financeiro:visualizar'], 'financeiro:criar': ['financeiro:lancar_financeiro'],
  'financeiro:saldo': ['financeiro:painel'], 'financeiro:efetivar': ['financeiro:efetivar_financeiro'],
  'financeiro:estornar': ['financeiro:estornar_financeiro'],
  'servicos:ler': ['servicos:visualizar'], 'servicos:criar': ['servicos:criar'], 'servicos:editar': ['servicos:editar'],
  'ordens-servico:ler': ['servicos:visualizar'], 'ordens-servico:criar': ['servicos:criar'],
  'ordens-servico:editar': ['servicos:editar'], 'ordens-servico:efetivar': ['servicos:faturar'],
  'ordens-servico:estornar': ['servicos:estornar'],
};
export function canUseApiScope(grants: readonly string[], scope: ApiScope) {
  return grants.includes('integracoes:gerenciar_tokens') && API_SCOPE_PERMISSIONS[scope].every(key => grants.includes(key));
}
