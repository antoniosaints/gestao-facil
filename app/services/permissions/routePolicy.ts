import { PERMISSION_BY_KEY } from './catalog';

export type PermissionRule = { permission?: string; editPermission?: string; idLocation?: 'body' | 'query'; selfService?: boolean; platformOnly?: boolean; rootOnly?: boolean; allowInactiveAccount?: boolean; requires?: string[] };

/** Usada para gerar o manifesto revisável das rotas; requisições só usam o manifesto registrado. */
export function permissionRuleForRoute(method: string, originalPath: string, handlers = ''): PermissionRule | null {
  const verb = method.toUpperCase();
  const read = verb === 'GET' || verb === 'HEAD';
  let path = originalPath.replace(/\/$/, '') || '/';
  if (/^\/api\/(admin|gerencia|system)(\/|$)/.test(path) || /toggleModeGerencial/.test(path)) return { platformOnly: true };
  if (/^\/api\/auth\//.test(path) || /^\/api\/usuarios\/(whoami|updatePerfil|updateSenha|select2)$/.test(path) || /^\/api\/(informativos|bugs)(\/|$)/.test(path) || /^\/api\/(subscribe|unsubscribe)$/.test(path)) return { selfService: true };
  if (path === '/send-notification') return { permission: 'configuracoes:editar' };
  if (path === '/api/contas/assinatura/status' && read) return { selfService: true };
  if (/^\/api\/contas\/assinatura(?:\/|$)/.test(path)) return { permission: 'configuracoes:gerenciar_assinatura', allowInactiveAccount: true };
  if (path === '/api/contas/onboarding/tour') return { selfService: true };
  if (/^\/api\/contas\/(info|infos|detalhes|indicacao|assinatura(?:\/status)?|verificarPermissao|verificarAssinatura|store\/modulos|verificar-status|parametros)$/.test(path) && read) return { selfService: true };
  if (path === '/api/contas/verificarPermissao' || path === '/api/contas/verificarAssinatura') return { selfService: true };
  if (/^\/api\/ia\//.test(path)) {
    const requires = path.includes('/insights/dashboard') ? ['dashboard:visualizar','vendas:painel','financeiro:painel','produtos:painel','clientes:visualizar']
      : path.includes('/atendimento/') ? ['atendimento:visualizar'] : path.includes('/financeiro/') ? ['financeiro:visualizar']
      : path.includes('/estoque/') ? ['produtos:visualizar'] : [];
    return { permission: 'core_ia:conversar', ...(requires.length ? { requires } : {}) };
  }
  if (/^\/api\/dashboard/.test(path)) return { permission: read ? 'dashboard:visualizar' : path.endsWith('/default') ? 'configuracoes:editar' : 'dashboard:personalizar' };
  if (path === '/api/usuarios/perfis/gerar-ia' && verb === 'POST') return { permission: 'perfis:criar', rootOnly: true, requires: ['core_ia:conversar'] };
  if (/^\/api\/usuarios\/perfis/.test(path)) return { permission: `perfis:${read ? 'visualizar' : verb === 'DELETE' ? 'excluir' : verb === 'POST' ? 'criar' : 'editar'}`, rootOnly: !read };
  if (/^\/api\/uploads\/cloud/.test(path)) return { permission: `arquivos:${read ? 'visualizar' : verb === 'DELETE' ? 'excluir' : 'enviar'}` };
  if (path === '/api/uploads/profile/user') return { selfService: true };
  if (path === '/api/uploads/profile') return { permission: 'configuracoes:editar' };
  if (/^\/api\/uploads\/subscriptions-pay/.test(path)) return { permission: 'financeiro:gerenciar_assinaturas_pagar' };
  if (/^\/api\/uploads\/financial-accounts/.test(path)) return { permission: 'financeiro:gerenciar_contas' };
  if (/^\/api\/printer\//.test(path)) return { selfService: true };
  if (path.startsWith('/api/modofacil/')) {
    path = path.replace('/api/modofacil/', '/api/').replace('/api/pessoas', '/api/clientes').replace('/api/estoque', '/api/produtos');
    if (path.startsWith('/api/configuracoes') || path.startsWith('/api/parametros')) path = '/api/contas/configuracoes';
    else if (path === '/api/configuracao') return read ? { selfService: true } : { permission: 'configuracoes:editar' };
    if (path.startsWith('/api/financeiro')) path = path.replace('/api/financeiro', '/api/lancamentos');
    if (/^\/api\/relatorios\//.test(path)) {
      path = path.replace('/api/relatorios/financeiro', '/api/lancamentos/relatorios').replace('/api/relatorios/vendas', '/api/vendas/relatorios').replace('/api/relatorios/produtos', '/api/produtos/relatorios').replace('/api/relatorios/servicos', '/api/servicos/relatorios');
    }
  }
  let module = ({ produtos: 'produtos', clientes: 'clientes', vendas: 'vendas', servicos: 'servicos', lancamentos: 'financeiro', emprestimos: 'emprestimos', metas: 'metas', usuarios: 'usuarios', contas: 'configuracoes', assinaturas: 'assinaturas', whatsapp: 'whatsapp', loja: 'loja_virtual', combos: 'combos', reservas: 'reservas', arenas: 'arena', ia: 'core_ia', gemini: 'core_ia', uploads: 'configuracoes', comandas: 'vendas', integracao: 'integracoes' } as Record<string, string>)[path.split('/')[2]];
  if (/^\/api\/v1\/restaurante/.test(path)) module = 'restaurante';
  if (/^\/api\/v1\/ourive/.test(path)) module = 'ourive';
  if (/^\/api\/v1\/notas-fiscais/.test(path)) module = 'notas_fiscais';
  if (/^\/api\/comandas(\/|$)/.test(path)) return { permission: !read && /\/configuracao/.test(path) ? 'restaurante:configuracoes_gerenciar' : 'restaurante:comandas_operar' };
  if (!module) return null;
  const route = path.toLowerCase();
  let action = read ? 'visualizar' : verb === 'DELETE' ? 'excluir' : verb === 'PATCH' || verb === 'PUT' || path.includes('/:') ? 'editar' : 'criar';
  let editPermission: string | undefined;
  const capability = /require(?:Restaurante|Ourive)Access\(["']([^"']+)["']\)/.exec(handlers)?.[1];
  if (capability && (module === 'restaurante' || module === 'ourive')) action = capability.toLowerCase();
  else if (module === 'restaurante' || module === 'ourive') {
    if (/\/(acesso|entregador)(\/|$)/.test(route)) return { selfService: true };
  }
  else if (module === 'configuracoes') {
    if (/\/(atualizar|parametros)(\/|$)/.test(route)) action = 'editar';
    else if (route.includes('/store/')) action = read ? 'visualizar' : 'gerenciar_apps';
    else if (/chave|token|gateway|mercadopago|mercado-pago|abacate|whatsapp/.test(route)) action = 'gerenciar_integracoes';
  }
  else if (module === 'whatsapp') {
    if (/conversas|contatos|messages|agentes|atendimentos|graficos\/painel|\/atendimento/.test(route)) module = 'atendimento';
    if (/mensagens|messages|localizacao|\/audio|\/imagem/.test(route) && !read && verb !== 'DELETE') action = 'enviar_mensagem';
    else if (/transferir|redistribuir|atribuir/.test(route)) action = 'transferir';
    else if (/finalizar|reabrir/.test(route)) action = 'finalizar';
    else if (module === 'whatsapp' && !read && verb !== 'DELETE') action = 'configurar';
    else if (/agentes/.test(route) && !read) action = 'configurar';
    else if (/graficos|relatorios/.test(route)) action = 'painel';
    if (/ferramentas\/vendas/.test(route)) return { permission: read ? 'atendimento:visualizar' : 'atendimento:enviar_mensagem', requires: [read ? 'vendas:visualizar' : 'vendas:exportar'] };
  }
  else if (module === 'loja_virtual') {
    if (/\/config/.test(route)) action = read ? 'visualizar' : 'configurar';
    else if (!read && /\/pedidos/.test(route) && verb !== 'DELETE') action = 'operar_pedidos';
    else if (/resumo/.test(route)) action = 'painel';
  }
  else if (module === 'core_ia') action = /config|chave/.test(route) ? 'configurar' : 'conversar';
  else if (module === 'integracoes') action = 'gerenciar_tokens';
  else if (module === 'financeiro') {
    if (/\/caixinhas/.test(route)) { module = 'caixinhas'; if (!read && /moviment|deposit|sac|retir/.test(route)) action = 'movimentar'; }
    else if (/\/cartoes|\/faturas/.test(route)) { module = 'cartoes'; if (!read && /pagar|pagamento/.test(route)) action = 'pagar_fatura'; else if (!read && /vincul|desvincul/.test(route)) action = 'vincular_lancamentos'; }
    else if (/select2|\/opcoes|filtros\//.test(route) || (read && /\/lancamentos\/(categorias|contas)$/.test(route))) action = 'consultar_opcoes';
    else if (!read && /\/contas\/transferir|\/transferencias/.test(route)) action = 'transferir_contas';
    else if (!read && /ajustar-saldo/.test(route)) action = 'ajustar_saldo';
    else if (/\/contas/.test(route) && !read) action = verb === 'DELETE' ? 'excluir_contas' : 'gerenciar_contas';
    else if (/\/categorias/.test(route) && !read) action = verb === 'DELETE' ? 'excluir_categorias' : 'gerenciar_categorias';
    else if (/\/assinaturas-pagar/.test(route) && !read) action = 'gerenciar_assinaturas_pagar';
    else if (/\/inadimplencia/.test(route) && !read) action = 'gerenciar_inadimplencia';
    else if (!read && /pdf|download|export/.test(route)) action = 'exportar';
    else if (/\/cobrancas/.test(route) && !read) action = /estornar/.test(route) ? 'estornar_cobrancas' : 'gerenciar_cobrancas';
    else if (/recorrencia/.test(route) && !read) action = 'gerenciar_recorrencias';
    else if (/\/parcelas\/cliente$/.test(route)) action = 'visualizar';
    else if (/estornar/.test(route)) action = 'estornar_financeiro';
    else if (/pagar|efetivar/.test(route)) action = 'efetivar_financeiro';
    else if (/ignorar|calculos-gerais/.test(route)) action = 'ignorar_financeiro';
    else if (/excluir|deletar/.test(route) || verb === 'DELETE') action = 'excluir_financeiro';
    else if (/importar/.test(route)) action = 'importar';
    else if (/pdf|recibo|comprovante|download|export/.test(route)) action = 'exportar';
    else if (/relatorios|graficos|dashboard|resumo/.test(route)) action = 'painel';
    else if (!read) action = /atualizar|notificacao|converter|alterar|\/:id\/parcelas$/.test(route) || verb === 'PATCH' || verb === 'PUT' ? 'editar_financeiro' : 'lancar_financeiro';
  }
  else if (module === 'vendas' && /\/pdv\/|\/caixa\//.test(route) && !/finalizar-?venda/.test(route)) {
    module = 'caixas';
    if (/fecharcaixagerencial|caixa\/fechar-gerencial/.test(route)) action = 'fechar_gerencial';
    else if (/fecharcaixa|caixa\/fechar/.test(route)) action = 'fechar';
    else if (/abrircaixa|entrarcaixa|caixa\/(abrir|entrar)/.test(route)) action = 'abrir';
    else if (/movimentar/.test(route)) action = 'movimentar';
    else if (/pdf|whatsapp/.test(route)) action = 'exportar';
    else if (/criarpdv/.test(route)) action = 'criar';
  }
  else if (module === 'produtos') {
    if (/select2|\/opcoes/.test(route)) action = 'consultar_opcoes';
    else if (/reposicao/.test(route) && !read) action = 'repor_estoque';
    else if (/descarte/.test(route)) action = 'descartar_estoque';
    else if (/importar/.test(route)) action = 'importar';
    else if (/catalogo\/visibilidade/.test(route)) action = 'alterar_catalogo';
    else if (/etiquetas|pdf|relatorio|download/.test(route)) action = 'exportar';
    else if (/graficos|analytics|resumo|indicadores/.test(route)) action = 'painel';
  }
  else if (module === 'clientes') {
    if (/whatsapp\/enviar/.test(route)) return { permission: 'whatsapp:enviar_mensagem' };
    if (/select2/.test(route)) action = 'consultar_opcoes';
    else if (/financeiro|score|cobranca|estatisticas|stats/.test(route)) action = 'visualizar_financeiro';
  }
  else if (module === 'notas_fiscais') {
    if (/config|certificado|conexao|integracao.*token/.test(route)) action = read ? 'visualizar' : 'configurar';
    else if (/cancel|substituir|corrigir/.test(route)) action = 'cancelar';
    else if (/emitir|emissao|reenviar|vendas.*documentos|nfs-e\/rps/.test(route)) action = 'emitir';
    else if (/pdf|xml|download/.test(route)) action = 'exportar';
    else if (/consultar/.test(route)) action = 'visualizar';
  }
  if (['vendas', 'servicos', 'emprestimos', 'assinaturas', 'reservas', 'arena'].includes(module)) {
    if (/estornar|\/estorno$/.test(route)) action = 'estornar';
    else if (/faturar|efetivar|checkout|finalizar-?venda/.test(route)) action = module === 'vendas' || module === 'servicos' ? 'faturar' : module === 'emprestimos' ? 'receber' : module === 'assinaturas' ? 'cobrar' : 'confirmar';
    else if (/cancelar|\/cancel$/.test(route)) action = 'cancelar';
    else if (/confirmar|finalizar|\/confirm$|\/complete$/.test(route) && (module === 'arena' || module === 'reservas')) action = 'confirmar';
    else if (/quadras/.test(route) && module === 'arena' && !read) action = 'gerenciar_quadras';
    else if (/comprovante.*(aprovar|rejeitar)|analisar-comprovante/.test(route) && module === 'emprestimos') action = 'analisar_comprovante';
    else if (/pdf|export|relatorio|download/.test(route)) action = 'exportar';
    else if (/cupom/.test(route) && module === 'vendas') action = 'imprimir';
    else if (/graficos|resumo|painel|indicadores/.test(route)) action = 'painel';
    else if (/select2/.test(route) && module === 'servicos') action = 'consultar_opcoes';
  }
  if (module === 'reservas' && /\/config$/.test(route)) action = 'configurar';
  if (module === 'assinaturas' && (/gerar-ciclo|gerar-gateway/.test(route))) action = 'cobrar';
  if (module === 'assinaturas' && /\/dashboard$/.test(route)) action = 'painel';
  if (module === 'cartoes' && /\/efetivar$/.test(route)) action = 'pagar_fatura';
  if (module === 'emprestimos') {
    if (/\/config$/.test(route)) action = 'configurar';
    else if (/\/baixas$/.test(route)) action = 'receber';
    else if (/\/pagamentos\/[^/]+\/aprovar$/.test(route)) action = 'analisar_comprovante';
    else if (/simulacao|cotacao|consultar-gateway/.test(route)) action = 'visualizar';
  }
  if (/\/edicao$/.test(route) && ['vendas', 'servicos'].includes(module)) action = 'editar';
  if (module === 'ourive' && /\betapas\//.test(route) && !read) action = 'producao';
  // Somente endpoints que realmente fazem criação/edição no mesmo handler.
  // Os demais não podem transformar um campo `id` ignorado em autorização de criação.
  const sharedSaveEndpoints: Record<string, 'body' | 'query'> = {
    '/api/usuarios/salvar': 'body', '/api/clientes': 'body', '/api/produtos': 'body',
    '/api/produtos/variantes': 'body', '/api/produtos/categorias': 'body',
    '/api/servicos': 'body', '/api/servicos/ordens': 'query', '/api/vendas/criar': 'query',
    '/api/metas': 'body', '/api/assinaturas/assinaturas': 'body', '/api/assinaturas/planos': 'body',
    '/api/reservas/recursos': 'body', '/api/reservas/excecoes': 'body',
    '/api/arenas/reservas/agendar': 'query', '/api/modofacil/produtos/categorias': 'body',
  };
  const idLocation = verb === 'POST' ? sharedSaveEndpoints[originalPath.replace(/\/$/, '')] : undefined;
  if (idLocation && action === 'criar') editPermission = `${module}:editar`;
  const permission = `${module}:${action}`;
  if (!PERMISSION_BY_KEY.has(permission) || (editPermission && !PERMISSION_BY_KEY.has(editPermission))) return null;
  return { permission, ...(editPermission ? { editPermission, idLocation } : {}) };
}

export function requestedPermission(rule: PermissionRule, body?: unknown, queryId?: unknown) {
  const id = rule.idLocation === 'query' ? queryId : body && typeof body === 'object' && 'id' in body ? (body as { id?: unknown }).id : undefined;
  return rule.editPermission && id != null && id !== '' && id !== 0 && id !== '0' && id !== false ? rule.editPermission : rule.permission;
}
