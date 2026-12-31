/** A IA usa a mesma autorização das operações HTTP, inclusive depois de uma proposta ter sido aprovada. */
export const TOOL_PERMISSIONS: Record<string, string[]> = {
  buscarAjudaSistema: [], getCapacidadesCoreIa: [],
  buscarClientePorNomeParaOperacao: ['clientes:consultar_opcoes'],
  getClientesSistema: ['clientes:visualizar'], createClienteNovo: ['clientes:criar'],
  getProdutosSistema: ['produtos:visualizar'], getProdutoReposicao: ['produtos:repor_estoque'],
  getMovimentacoesEstoque: ['produtos:visualizar'], createProdutoNovo: ['produtos:criar'],
  createReposicaoEstoqueProduto: ['produtos:repor_estoque'], gerarRelatorioProdutosPdf: ['produtos:exportar'],
  getServicosSistema: ['servicos:visualizar'], createServicoNovo: ['servicos:criar'],
  getOrdensPorStatus: ['servicos:visualizar'], getResumoOrdensServicos: ['servicos:painel'],
  createVendaNova: ['vendas:criar'], getResumoVendas: ['vendas:painel'], gerarRelatorioVendasPdf: ['vendas:exportar'],
  createLancamentoFinanceiro: ['financeiro:lancar_financeiro'], getResumoFinanceiro: ['financeiro:painel'],
  getLancamentosPorPeriodo: ['financeiro:visualizar'], consultarPendenciasFinanceiras: ['financeiro:visualizar'],
  getDemonstrativoFinanceiro: ['financeiro:painel'], gerarRelatorioFinanceiroPdf: ['financeiro:exportar'],
  selecionarContaFinanceira: ['financeiro:consultar_opcoes'], selecionarProdutoVenda: ['produtos:consultar_opcoes', 'vendas:criar'],
  getPanoramaNegocio: ['dashboard:visualizar', 'vendas:painel', 'financeiro:painel', 'produtos:painel', 'clientes:visualizar'],
};

export function toolPermissionsAllow(grants: readonly string[], name: string) {
  const required = TOOL_PERMISSIONS[name];
  if (!required || !required.every(permission => grants.includes(permission))) return false;
  return !name.startsWith('create') || grants.includes('core_ia:executar_acoes');
}
