import { isWriteTool, requiredToolPermission } from "./coreIaToolPolicy";

export type CoreIaDomain =
  | "financeiro"
  | "vendas"
  | "produtos"
  | "servicos"
  | "clientes"
  | "ajuda"
  | "analise";
export const coreIaDomains: Record<CoreIaDomain, string> = {
  financeiro: "Financeiro",
  vendas: "Vendas",
  produtos: "Produtos e estoque",
  servicos: "Serviços e OS",
  clientes: "Clientes",
  ajuda: "Ajuda do sistema",
  analise: "Análise do negócio",
};
const entries = [
  ["buscarAjudaSistema", "ajuda", "Orientar o uso das telas"],
  ["getCapacidadesCoreIa", "ajuda", "Consultar capacidades disponíveis"],
  [
    "buscarClientePorNomeParaOperacao",
    "clientes",
    "Identificar cliente para uma operação",
  ],
  ["getClientesSistema", "clientes", "Consultar clientes e fornecedores"],
  ["createClienteNovo", "clientes", "Cadastrar cliente"],
  [
    "getProdutosSistema",
    "produtos",
    "Consultar produtos, variantes, preços e estoque",
  ],
  ["getProdutoReposicao", "produtos", "Localizar produto para reposição"],
  ["getMovimentacoesEstoque", "produtos", "Consultar movimentações de estoque"],
  ["createProdutoNovo", "produtos", "Cadastrar produto"],
  ["createReposicaoEstoqueProduto", "produtos", "Repor estoque"],
  [
    "gerarRelatorioProdutosPdf",
    "produtos",
    "Exportar catálogo, estoque ou produtos vendidos em PDF",
  ],
  ["getServicosSistema", "servicos", "Consultar catálogo de serviços"],
  ["createServicoNovo", "servicos", "Cadastrar serviço do catálogo"],
  [
    "getOrdensPorStatus",
    "servicos",
    "Consultar ordens de serviço por situação",
  ],
  [
    "getResumoOrdensServicos",
    "servicos",
    "Consultar resumo de ordens de serviço",
  ],
  [
    "createVendaNova",
    "vendas",
    "Registrar venda de produtos ou serviços existentes",
  ],
  ["getResumoVendas", "vendas", "Consultar totais de vendas"],
  ["gerarRelatorioVendasPdf", "vendas", "Exportar vendas em PDF"],
  [
    "createLancamentoFinanceiro",
    "financeiro",
    "Registrar receita ou despesa em conta operacional",
  ],
  [
    "getResumoFinanceiro",
    "financeiro",
    "Consultar totais por data de lançamento",
  ],
  [
    "getLancamentosPorPeriodo",
    "financeiro",
    "Consultar lançamentos por período",
  ],
  [
    "consultarPendenciasFinanceiras",
    "financeiro",
    "Consultar parcelas pendentes pelo vencimento",
  ],
  [
    "getDemonstrativoFinanceiro",
    "financeiro",
    "Consultar DRE em caixa ou competência",
  ],
  [
    "gerarRelatorioFinanceiroPdf",
    "financeiro",
    "Exportar financeiro ou DRE 01/02 padrão em PDF",
  ],
  ["getPanoramaNegocio", "analise", "Consultar panorama do negócio"],
] as const;
export const CORE_IA_CAPABILITIES = entries.map(([name, domain, title]) => ({
  name,
  domain,
  title,
  write: isWriteTool(name),
  permission: requiredToolPermission(name),
}));
export const coreIaCapability = (name: string) =>
  CORE_IA_CAPABILITIES.find((c) => c.name === name);
export function coreIaAgentTools(
  domain: CoreIaDomain,
  writing: boolean,
  writeTool?: string,
) {
  const shared = new Set(["buscarAjudaSistema", "getCapacidadesCoreIa"]);
  if (domain === "vendas")
    [
      "getProdutosSistema",
      "getServicosSistema",
      "buscarClientePorNomeParaOperacao",
      "getClientesSistema",
    ].forEach((n) => shared.add(n));
  return CORE_IA_CAPABILITIES.filter(
    (c) =>
      (c.domain === domain ||
        shared.has(c.name) ||
        (domain === "analise" && !c.write)) &&
      (!c.write || (writing && c.name === writeTool)),
  ).map((c) => c.name);
}
export function coreIaCapabilitiesFor(names: Iterable<string>) {
  const allowed = new Set(names);
  return CORE_IA_CAPABILITIES.filter((c) => allowed.has(c.name)).map((c) => ({
    dominio: coreIaDomains[c.domain],
    operacao: c.title,
    ferramenta: c.name,
    confirmacaoPorBotao: c.write,
  }));
}
