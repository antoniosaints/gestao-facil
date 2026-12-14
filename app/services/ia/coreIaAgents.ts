import {
  coreIaAgentTools,
  coreIaDomains,
  type CoreIaDomain,
} from "./coreIaCapabilities";
import type { resolveCoreIaContext } from "./coreIaIntent";
export const CORE_IA_AGENT_INSTRUCTIONS: Record<CoreIaDomain, string> = {
  financeiro:
    "Trate receitas, despesas, pendências e DRE. Venda mencionada na descrição/categoria não muda o lançamento para uma venda. Use somente contas operacionais; reservas de caixinhas e controles internos de cartões não são contas de entrada/saída. Busque contas ambíguas pelo seletor. Pendências são por vencimento; resumo por lançamento não representa saldo bancário. Exclua ignorados conforme os serviços existentes. Receber venda existente não autoriza receita avulsa duplicada. Categoria omitida usa Geral; forma de pagamento omitida usa o padrão da ferramenta, sempre expostos na revisão.",
  vendas:
    "Registre vendas de produtos ou serviços existentes. Resolva cliente e itens usando as buscas compartilhadas e SelectAjax, sem mudar o responsável pela venda. Preserve quantidades durante as seleções. Estoque zero é produto existente, mas não autoriza vender estoque indisponível. Use preços do catálogo quando omitidos. Criar venda finalizada com pagamento pendente não equivale a faturar/receber. Não cadastre cliente, produto ou serviço automaticamente para resolver a venda.",
  produtos:
    "Trate catálogo, variantes, preços, estoque e reposição. Busque termos parciais como ssd e diferenças 240gb/240 gb, mantendo código e capacidade. Estoque zero não é ausência. SelectAjax resolve ambiguidades; preserve produto, quantidade, custo e nota já informados. Reposição exige produto e quantidade; custo e nota são opcionais. Preço de venda não é custo. Cadastro de produto exige nome/preço; estoques omitidos assumem zero.",
  servicos:
    "Diferencie serviço do catálogo, venda de serviço e ordem de serviço. Consulte catálogo e OS com as ferramentas disponíveis. Pode preparar cadastro de serviço com nome e preço. Criar, faturar ou estornar OS não está disponível neste catálogo de ferramentas; oriente a tela Serviços > OS, sem substituir por cadastro de serviço ou receita avulsa.",
  clientes:
    "Consulte e cadastre clientes e fornecedores. Use SelectAjax para nomes ambíguos. Cliente exige nome; telefone, documento, endereço e email são opcionais. Não invente dados pessoais e não duplique um cadastro existente.",
  ajuda:
    "Responda como usar o sistema e indique as telas documentadas. Consulte buscarAjudaSistema ou getCapacidadesCoreIa quando necessário. Documentação descreve funcionalidades; não confirma que uma operação foi executada. Não ofereça ferramentas que não constam no catálogo disponível.",
  analise:
    "Responda panoramas e análises com ferramentas de leitura. Para pedidos de vários domínios, consulte cada fonte necessária e mantenha critérios e períodos explícitos. Use totais calculados pelos serviços, sem somar amostras como se fossem o universo. PDFs pertencem às ferramentas do assunto. Nenhuma escrita é permitida neste agente.",
};
export function coreIaAgentFor(
  context: ReturnType<typeof resolveCoreIaContext>,
): CoreIaDomain {
  if (context.mode === "autoajuda") return "ajuda";
  if (context.reportTools.length > 1) return "analise";
  return (
    (
      {
        "lançamento financeiro": "financeiro",
        venda: "vendas",
        produto: "produtos",
        serviço: "servicos",
        cliente: "clientes",
        negócio: "analise",
      } as Record<string, CoreIaDomain>
    )[context.entity] ?? "ajuda"
  );
}
export function coreIaAgentDefinition(
  domain: CoreIaDomain,
  context: ReturnType<typeof resolveCoreIaContext>,
) {
  return {
    domain,
    title: coreIaDomains[domain],
    instructions: CORE_IA_AGENT_INSTRUCTIONS[domain],
    tools: coreIaAgentTools(
      domain,
      context.mode === "cadastro",
      context.writeTool,
    ),
  };
}
