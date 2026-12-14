import type { PermissaoUsuario } from "../../../generated/client";

export const MAIN_VISIBLE_MENU_KEYS = [
  "dashboard",
  "metas",
  "vendas",
  "financeiro",
  "produtos",
  "servicos",
  "clientes",
  "assinaturas",
  "core-ia",
  "whatsapp",
  "atendimento",
  "api",
  // A Loja Virtual passou a ser configurável como os demais menus. Contas anteriores a essa
  // mudança recebem a key por migration; sem isso a whitelist esconderia a loja delas.
  "loja-virtual",
  "arena",
  "reservas",
  "restaurante",
  "ourive",
  "notas-fiscais",
  "usuarios",
  "configuracoes",
  "changelog",
  "perfil",
  "loja",
] as const;

export const ROOT_ALWAYS_VISIBLE_MENU_KEYS = ["configuracoes"] as const;

// Submenus que podem ser ocultados individualmente. Keys no formato "pai:filho" (com ":"),
// o que as diferencia das keys de menu de topo (sem ":"). No array `menusVisiveis`, keys de
// topo funcionam como whitelist (presente = visível) e keys de submenu como blacklist
// (presente = OCULTO). Exceções opt-in: financeiro:caixinhas e financeiro:cartoes
// são ativados apenas quando presentes. Deve espelhar a política do frontend.
export const KNOWN_SUBMENU_KEYS = [
  "vendas:painel",
  "vendas:lista",
  "vendas:pdv",
  "vendas:caixas",
  "financeiro:painel",
  "financeiro:lancamentos",
  "financeiro:acompanhamento",
  "financeiro:contas-a-receber",
  "financeiro:contas-a-pagar",
  "financeiro:contas",
  "financeiro:caixinhas",
  "financeiro:cartoes",
  "financeiro:assinaturas-a-pagar",
  "financeiro:inadimplencia",
  "financeiro:cobrancas",
  "financeiro:demonstrativo",
  "financeiro:plano-de-contas",
  "produtos:painel",
  "produtos:lista",
  "produtos:categorias",
  "produtos:combos",
  "produtos:reposicao",
  "produtos:movimentacoes",
  "servicos:painel",
  "servicos:os",
  "servicos:lista",
  "arena:painel",
  "arena:calendario",
  "arena:reservas",
  "arena:quadras",
  "arena:comandas",
  "reservas:painel",
  "reservas:calendario",
  "reservas:lista",
  "reservas:recursos",
  "reservas:configuracoes",
  "restaurante:cardapio",
  "restaurante:salao",
  "restaurante:comandas",
  "restaurante:kds",
  "restaurante:impressao",
  "restaurante:pedidos",
  "restaurante:configuracoes",
  "ourive:painel",
  "ourive:ordens",
  "ourive:producao",
  "ourive:pecas",
  "ourive:equipe",
  "ourive:comissoes",
  "ourive:relatorios",
  "ourive:configuracoes",
  "notas-fiscais:nfse",
  "notas-fiscais:nfe",
  "notas-fiscais:nfce",
  "notas-fiscais:painel",
  "notas-fiscais:relatorio",
  "notas-fiscais:homologacao",
  "notas-fiscais:configuracoes",
  "assinaturas:painel",
  "assinaturas:lista",
  "assinaturas:planos",
  "assinaturas:cobrancas",
  "assinaturas:comodatos",
  "atendimento:painel",
  "atendimento:chat",
  "atendimento:contatos",
  "atendimento:agentes",
  "atendimento:relatorios",
] as const;

const knownMenuKeys = new Set<string>(MAIN_VISIBLE_MENU_KEYS);
const knownSubmenuKeys = new Set<string>(KNOWN_SUBMENU_KEYS);

export function canManageMenuVisibility(permissao?: PermissaoUsuario | string | null) {
  return permissao === "root";
}

export function normalizeVisibleMenuKeys(keys?: string[] | null): string[] | null {
  if (!Array.isArray(keys)) return null;

  const normalized = keys.filter(
    (key, index) =>
      (knownMenuKeys.has(key) || knownSubmenuKeys.has(key)) &&
      keys.indexOf(key) === index
  );

  for (const key of ROOT_ALWAYS_VISIBLE_MENU_KEYS) {
    if (!normalized.includes(key)) normalized.push(key);
  }

  return normalized;
}
