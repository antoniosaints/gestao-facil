import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROFILES, PERMISSION_MODULES, PERMISSION_BY_KEY, defaultPermissionKeys, validatePermissionKeys, installedPermissionCatalog, canAssignPermissions } from './catalog';
import { resolveUserPermissions, publicUser, type AccessUser } from './accessPolicy';
import { authorizeRequest, getRequestPermission } from './requestAccess';
import manifest from './routes.json';
import { toolPermissionsAllow } from './toolPolicy';
import { permissionSocketRooms, SOCKET_EVENT_GRANTS } from './socketPolicy';
import { API_SCOPE_PERMISSIONS, canUseApiScope } from './apiScopes';

const allApps = new Set(PERMISSION_MODULES.flatMap(m => m.appCodigo ? [m.appCodigo] : []));
const base: AccessUser = { id: 1, contaId: 10, status: 'ATIVO', permissao: 'admin' };
const custom = (keys: unknown, change: Record<string, unknown> = {}): AccessUser => ({ ...base, perfilAcessoId: 7, PerfilAcesso: { id: 7, contaId: 10, nome: 'Consulta', codigoPadrao: null, permissoes: keys, ativo: true, versao: 1, ...change } });
const user = (grants: string[], change = {}) => ({ status: 'ATIVO', contaStatus: 'ATIVO', permissao: 'admin', permissoes: grants, ...change });
test('catálogo possui chaves únicas e todos os padrões legados', () => {
  const keys = PERMISSION_MODULES.flatMap(m => m.permissoes.map(p => p.chave));
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(DEFAULT_PROFILES.map(p => p.codigo), ['root','admin','gerente','vendedor','tecnico','usuario']);
  assert(defaultPermissionKeys('usuario').includes('vendas:visualizar'));
  assert(!defaultPermissionKeys('vendedor').includes('financeiro:lancar_financeiro'));
  assert(defaultPermissionKeys('gerente').includes('financeiro:lancar_financeiro'));
  assert(!defaultPermissionKeys('admin').includes('perfis:criar'));
  assert(defaultPermissionKeys('root').includes('perfis:criar'));
});
test('perfil personalizado não herda os privilégios do enum legado admin', () => {
  assert.deepEqual(resolveUserPermissions(custom(['vendas:visualizar']), allApps), ['vendas:visualizar']);
  assert.deepEqual(resolveUserPermissions(custom(['*','vendas:*','inexistente:criar']), allApps), []);
});
test('perfil desativado, ausente, de outra conta ou incompatível falha fechado', () => {
  for (const candidate of [custom(['vendas:visualizar'], { ativo: false }), custom(['vendas:visualizar'], { contaId: 99 }), custom([], { codigoPadrao: 'root' }), { ...base, perfilAcessoId: 7 }, { ...base, status: 'INATIVO' }]) assert.deepEqual(resolveUserPermissions(candidate, allApps), []);
});
test('módulos desinstalados somem do catálogo e das permissões efetivas', () => {
  assert(!installedPermissionCatalog(new Set()).some(m => m.appCodigo));
  assert(!resolveUserPermissions({ ...base, permissao: 'root' }, new Set()).includes('restaurante:comandas_operar'));
  assert(!resolveUserPermissions(custom(['vendas:visualizar','reservas:visualizar']), new Set()).includes('reservas:visualizar'));
  assert.throws(() => validatePermissionKeys(['reservas:visualizar'], new Set()));
});
test('root não é delegável e atribuição exige subconjunto', () => {
  assert.throws(() => validatePermissionKeys(['perfis:criar'], allApps));
  assert.throws(() => validatePermissionKeys(['inexistente:criar'], allApps));
  assert.throws(() => validatePermissionKeys('vendas:visualizar', allApps));
  assert(!resolveUserPermissions(custom(['perfis:criar']), allApps).includes('perfis:criar'));
  assert(!canAssignPermissions({ permissao: 'admin', permissoes: ['vendas:visualizar'] }, ['usuarios:criar']));
  assert(canAssignPermissions({ permissao: 'root', permissoes: [] }, ['usuarios:criar']));
});
test('respostas públicas não carregam hash de senha ou versão do token', () => {
  assert.deepEqual(publicUser({ id: 1, senha: 'private', tokenVersion: 7, nome: 'Teste' }), { id: 1, nome: 'Teste' });
});
test('todas as rotas privadas têm ação conhecida e negam usuário sem acesso', () => {
  for (const route of manifest) {
    const url = route.path.replace(/:[\w]+/g,'123');
    for (const key of [route.rule.permission, 'editPermission' in route.rule ? route.rule.editPermission : null, ...('requires' in route.rule ? route.rule.requires ?? [] : [])].filter(Boolean)) assert(PERMISSION_BY_KEY.has(key!), `${route.method} ${route.path}: ${key}`);
    const result = authorizeRequest({ method: route.method === 'ALL' ? 'GET' : route.method, url, user: user([]) });
    if (!route.rule.selfService && !route.rule.platformOnly) assert.equal(result.allowed, false, `${route.method} ${url}`);
    assert.equal(authorizeRequest({ method: route.method, url, user: user(defaultPermissionKeys('root'), { status: 'INATIVO' }) }).allowed, false);
  }
});
test('rotas desconhecidas são negadas inclusive ao root', () => {
  assert.equal(getRequestPermission('GET','/api/modulo-novo/123'), null);
  assert.equal(authorizeRequest({ method: 'POST', url: '/api/modulo-novo', user: user(defaultPermissionKeys('root'), { permissao: 'root' }) }).allowed, false);
});
test('consultar não concede criação, efetivação, estorno ou exclusão financeira', () => {
  for (const route of manifest.filter(r => r.rule.permission?.startsWith('financeiro:') && r.rule.permission !== 'financeiro:visualizar')) {
    assert.equal(authorizeRequest({ method: route.method, url: route.path.replace(/:[\w]+/g,'123'), body: {}, user: user(['financeiro:visualizar']) }).allowed, false, route.path);
  }
});
test('save com ID exige editar em vez de criar e caminhos estáticos prevalecem', () => {
  const route = manifest.find(r => r.rule.permission === 'usuarios:criar' && 'editPermission' in r.rule)!;
  assert(route);
  assert.equal(authorizeRequest({ method: 'POST', url: route.path, body: {}, user: user(['usuarios:criar']) }).allowed, true);
  assert.equal(authorizeRequest({ method: 'POST', url: route.path, body: { id: 2 }, user: user(['usuarios:criar']) }).allowed, false);
  assert.equal(getRequestPermission('GET','/api/usuarios/perfis')?.permission, 'perfis:visualizar');
  assert.equal(getRequestPermission('HEAD','/api/usuarios/perfis?foo=1')?.permission, 'perfis:visualizar');
});
test('apenas root gerencia perfis; superadmin real é necessário na plataforma', () => {
  assert.equal(authorizeRequest({ method: 'POST', url: '/api/usuarios/perfis', user: user(['perfis:criar']) }).allowed, false);
  assert.equal(authorizeRequest({ method: 'POST', url: '/api/usuarios/perfis', user: user(['perfis:criar'], { permissao: 'root' }) }).allowed, true);
  const route = manifest.find(r => r.rule.platformOnly)!;
  assert.equal(authorizeRequest({ method: route.method, url: route.path, user: user(defaultPermissionKeys('root'), { permissao: 'root' }) }).allowed, false);
  assert.equal(authorizeRequest({ method: route.method, url: route.path, user: user([], { superAdmin: true }) }).allowed, true);
  assert.equal(authorizeRequest({ method: route.method, url: route.path, user: user([], { superAdmin: true, impersonacao: {} }) }).allowed, false);
});
test('conta bloqueada conserva sessão própria e recuperação da assinatura apenas para quem pode gerenciá-la', () => {
  assert.equal(authorizeRequest({ method: 'GET', url: '/api/usuarios/whoami', user: user([], { contaStatus: 'BLOQUEADO' }) }).allowed, true);
  assert.equal(authorizeRequest({ method: 'GET', url: '/api/contas/assinatura/checkout', user: user(['configuracoes:gerenciar_assinatura'], { contaStatus: 'BLOQUEADO' }) }).allowed, true);
  assert.equal(authorizeRequest({ method: 'GET', url: '/api/vendas', user: user(defaultPermissionKeys('root'), { contaStatus: 'BLOQUEADO' }) }).allowed, false);
});
test('IA e API não contornam as permissões de ações', () => {
  assert(!toolPermissionsAllow(['core_ia:executar_acoes'], 'createLancamentoFinanceiro'));
  assert(!toolPermissionsAllow(['financeiro:lancar_financeiro'], 'createLancamentoFinanceiro'));
  assert(toolPermissionsAllow(['core_ia:executar_acoes','financeiro:lancar_financeiro'], 'createLancamentoFinanceiro'));
  assert(!toolPermissionsAllow(defaultPermissionKeys('root'), 'ferramentaDesconhecida'));
  for (const [scope,keys] of Object.entries(API_SCOPE_PERMISSIONS)) {
    assert(keys.every(key => PERMISSION_BY_KEY.has(key)));
    assert(!canUseApiScope(['integracoes:gerenciar_tokens'], scope as any));
    assert(canUseApiScope(['integracoes:gerenciar_tokens', ...keys], scope as any));
  }
});
test('salas de eventos privados só existem para os domínios concedidos', () => {
  assert.deepEqual(permissionSocketRooms(10, []), []);
  const rooms = permissionSocketRooms(10, ['vendas:visualizar']);
  assert.deepEqual(rooms, ['conta:10:evento:vendas:updatetable']);
  for (const keys of Object.values(SOCKET_EVENT_GRANTS)) assert(keys.every(key => PERMISSION_BY_KEY.has(key)), keys.join(','));
  assert(!permissionSocketRooms(10, ['whatsapp:visualizar']).some(room => room.includes('mensagem')));
});

test('edição com id na query exige a ação de editar, inclusive na rota chamada criar', () => {
  for (const [url,module] of [['/api/vendas/criar?id=123','vendas'],['/api/servicos/ordens?id=123','servicos']]) {
    assert.equal(authorizeRequest({method:'POST',url,user:user([`${module}:criar`])}).allowed,false);
    assert.equal(authorizeRequest({method:'POST',url,user:user([`${module}:editar`])}).allowed,true);
  }
});
test('uploads de configuração, financeiro e arquivos têm ações próprias', () => {
  assert.equal(getRequestPermission('POST','/api/uploads/profile')?.permission,'configuracoes:editar');
  assert.equal(getRequestPermission('POST','/api/uploads/profile/user')?.selfService,true);
  assert.equal(getRequestPermission('POST','/api/uploads/cloud/r2')?.permission,'arquivos:enviar');
  assert.equal(getRequestPermission('DELETE','/api/uploads/cloud/r2/delete')?.permission,'arquivos:excluir');
  assert.equal(getRequestPermission('POST','/api/uploads/financial-accounts/3/icon')?.permission,'financeiro:gerenciar_contas');
});

test('lançar pendente não permite marcar pago, entrada ou ignorado no mesmo payload', () => {
  const grants=['financeiro:lancar_financeiro'];
  assert.equal(authorizeRequest({method:'POST',url:'/api/lancamentos',body:{lancamentoEfetivado:false},user:user(grants)}).allowed,true);
  for(const body of [{lancamentoEfetivado:true},{valorEntrada:10},{ignorado:true},{cartaoCreditoId:1}]) assert.equal(authorizeRequest({method:'POST',url:'/api/lancamentos',body,user:user(grants)}).allowed,false);
});
test('insights de IA e envio de venda pelo atendimento exigem acesso ao domínio de origem', () => {
  assert.equal(authorizeRequest({method:'POST',url:'/api/ia/insights/dashboard',user:user(['core_ia:conversar'])}).allowed,false);
  assert.equal(authorizeRequest({method:'GET',url:'/api/whatsapp/conversas/1/ferramentas/vendas',user:user(['atendimento:visualizar'])}).allowed,false);
  assert.equal(authorizeRequest({method:'PATCH',url:'/api/whatsapp/conversas/1',body:{atendenteId:2},user:user(['atendimento:editar'])}).allowed,false);
  assert.equal(authorizeRequest({method:'PATCH',url:'/api/whatsapp/conversas/1',body:{status:'FINALIZADA'},user:user(['atendimento:editar'])}).allowed,false);
});

test('um id ignorado pelo handler não transforma edição em criação autorizada', () => {
  for (const [url,grant] of [['/api/lancamentos','financeiro:editar_financeiro'],['/api/combos','combos:editar'],['/api/modofacil/produtos','produtos:editar']]) {
    assert.equal(authorizeRequest({method:'POST',url,body:{id:123},user:user([grant])}).allowed,false,url);
  }
  assert.equal(authorizeRequest({method:'POST',url:'/api/vendas/criar',body:{id:123},user:user(['vendas:editar'])}).allowed,false);
});
test('o status básico da conta é disponível para a sessão de qualquer perfil ativo', () => {
  assert.equal(authorizeRequest({method:'GET',url:'/api/contas/assinatura/status',user:user([])}).allowed,true);
});

test('compatibilidade numérica não concede admin a perfis personalizados na consulta da sessão', async () => {
  const { legacyPermissionAllows }=await import('./legacyPolicy');
  const actor={permissao:'admin',status:'ATIVO',contaId:10};
  const session={contaId:10,perfilPersonalizado:true};
  assert.equal(legacyPermissionAllows(actor,session,4),false);
  assert.equal(legacyPermissionAllows(actor,{...session,permissaoValidada:'sessao:propria'},4),false);
  assert.equal(legacyPermissionAllows(actor,{...session,permissaoValidada:'vendas:editar'},4),true);
  assert.equal(legacyPermissionAllows(actor,{...session,permissaoValidada:'vendas:editar'},100),false);
  assert.equal(legacyPermissionAllows({...actor,contaId:99},{...session,permissaoValidada:'vendas:editar'},4),false);
});
