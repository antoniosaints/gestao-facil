import test from 'node:test';
import assert from 'node:assert/strict';
import { generateAccessProfile } from './profileAiService';
import { AccessError } from './profileService';
import { IaQuotaExcededError } from '../ia/iaUsageService';
import { authorizeRequest, getRequestPermission } from './requestAccess';
import type { AccessUser } from './accessPolicy';

const root: AccessUser = { id: 1, contaId: 10, permissao: 'root', status: 'ATIVO' };
const input = { necessidade: 'Vendedor que cria vendas, sem excluir ou acessar o financeiro.' };
const draft = { nome: 'Vendedor de balcão', descricao: 'Cadastro e vendas.', permissoes: ['vendas:criar'], observacoes: [] };
const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };
function setup(output: unknown = draft, apps = new Set(['core-ia'])) {
  const calls: any[] = [];
  return { calls, ports: { installedApps: async (account: number) => { assert.equal(account,10); return apps; }, generate: async (params: any) => { calls.push(params); return { text: typeof output === 'string' ? output : JSON.stringify(output), usage }; } } };
}
const code = (expected: string) => (error: any) => error instanceof AccessError && error.code === expected;
test('IA de perfis exige root ativo, CORE IA instalado e permissão atual', async () => {
  const env=setup();
  for(const actor of [{...root,permissao:'admin'},{...root,status:'INATIVO'}]) await assert.rejects(()=>generateAccessProfile(actor,input,env.ports),code('root_required'));
  const inactive=setup(draft,new Set());
  await assert.rejects(()=>generateAccessProfile(root,input,inactive.ports),code('core_ia_module_inactive'));
  const disabled={...root,perfilAcessoId:1,PerfilAcesso:{id:1,contaId:10,nome:'Root',codigoPadrao:'root',ativo:false,versao:1,permissoes:[]}};
  await assert.rejects(()=>generateAccessProfile(disabled,input,env.ports),code('permission_denied'));
  assert.equal(env.calls.length,0);assert.equal(inactive.calls.length,0);
});
test('solicitação limita tamanho e não permite injetar conta, permissões ou ID', async () => {
  const env=setup();
  for(const value of [{necessidade:'x'},{necessidade:'x'.repeat(2001)},{...input,contaId:99},{...input,permissoes:['perfis:criar']},{...input,id:7},null]) await assert.rejects(()=>generateAccessProfile(root,value,env.ports),code('invalid_profile_ai_request'));
  assert.equal(env.calls.length,0);
});
test('gera um rascunho com o catálogo instalado, quota padrão e dependências mínimas', async () => {
  const env=setup();const result=await generateAccessProfile(root,input,env.ports);
  assert.equal(env.calls.length,1);
  const request=env.calls[0];
  assert.equal(request.contaId,10);assert.equal(request.feature,'perfil_acesso');assert.equal(request.json,true);assert.notEqual(request.checkQuota,false);
  const prompt=JSON.parse(request.prompt);
  assert.equal(prompt.necessidade,input.necessidade);
  assert(!prompt.catalogoDisponivel.some((m:any)=>m.modulo==='Reservas'));
  const keys=prompt.catalogoDisponivel.flatMap((m:any)=>m.permissoes.map((p:any)=>p.chave));
  assert(!keys.includes('perfis:criar'));assert(!keys.includes('servicos:criar'));
  assert.deepEqual(request.responseSchema.properties.permissoes.items.enum,keys);
  assert(result.permissoes.includes('vendas:visualizar'));assert(result.permissoes.includes('clientes:consultar_opcoes'));
  assert(result.permissoes.includes('produtos:consultar_opcoes'));assert(!result.permissoes.includes('servicos:consultar_opcoes'));
  assert(!result.permissoes.includes('financeiro:visualizar'));assert(!result.permissoes.includes('vendas:excluir'));
  assert(!('id' in result));assert(!('ativo' in result));assert(!('contaId' in result));
});
test('completa dependências transitivas do PDV sem conceder o financeiro completo', async () => {
  const env=setup({...draft,permissoes:['vendas:pdv']});const result=await generateAccessProfile(root,input,env.ports);
  for(const key of ['vendas:faturar','caixas:abrir','caixas:visualizar','financeiro:consultar_opcoes'])assert(result.permissoes.includes(key),key);
  assert(!result.permissoes.includes('financeiro:visualizar'));assert(!result.permissoes.includes('financeiro:estornar_financeiro'));
});
test('resposta não pode conceder root, inventar ações ou usar módulos não instalados', async () => {
  for(const key of ['perfis:criar','perfis:editar','perfis:excluir','reservas:visualizar','modulo_falso:criar','*']) {
    const env=setup({...draft,permissoes:[key]});
    await assert.rejects(()=>generateAccessProfile(root,input,env.ports),code('profile_ai_invalid_response'));
  }
});
test('rejeita JSON inválido, campos extras, dados excessivos e listas malformadas', async () => {
  for(const output of ['não é JSON',JSON.stringify({...draft,superAdmin:true}),JSON.stringify({...draft,nome:'x'.repeat(101)}),JSON.stringify({...draft,permissoes:'vendas:criar'}),'x'.repeat(80001)]) {
    const env=setup(output);await assert.rejects(()=>generateAccessProfile(root,input,env.ports),code('profile_ai_invalid_response'));
  }
});
test('nome padrão é transformado em nome personalizado e observações são preservadas', async () => {
  const env=setup({...draft,nome:'Administrador',observacoes:['Confirme se o operador pode estornar vendas.']});
  const result=await generateAccessProfile(root,input,env.ports);
  assert.equal(result.nome,'Administrador personalizado');assert.equal(result.observacoes.length,1);
});
test('não entrega sugestão se o CORE IA for desativado ou os módulos mudarem durante a geração', async () => {
  for(const current of [new Set<string>(),new Set(['core-ia','reservas'])]) {
    let reads=0;const env=setup();
    await assert.rejects(()=>generateAccessProfile(root,input,{...env.ports,installedApps:async()=>++reads===1?new Set(['core-ia']):current}),code(current.has('core-ia')?'profile_ai_modules_changed':'core_ia_module_inactive'));
  }
});
test('preserva limite de quota e não expõe erros do provedor', async () => {
  const env=setup();const quota=new IaQuotaExcededError();
  await assert.rejects(()=>generateAccessProfile(root,input,{...env.ports,generate:async()=>{throw quota}}),error=>error===quota);
  await assert.rejects(()=>generateAccessProfile(root,input,{...env.ports,generate:async()=>{throw new Error('provider internal credential')}}),code('profile_ai_unavailable'));
});
test('rota de geração exige criação de perfis, CORE IA e root real da conta', () => {
  assert.deepEqual(getRequestPermission('POST','/api/usuarios/perfis/gerar-ia'),{permission:'perfis:criar',rootOnly:true,requires:['core_ia:conversar']});
  const user={status:'ATIVO',contaStatus:'ATIVO',permissao:'root',permissoes:['perfis:criar','core_ia:conversar']};
  assert.equal(authorizeRequest({method:'POST',url:'/api/usuarios/perfis/gerar-ia',user}).allowed,true);
  for(const change of [{permissao:'admin'},{permissoes:['perfis:criar']},{permissoes:['core_ia:conversar']}]) assert.equal(authorizeRequest({method:'POST',url:'/api/usuarios/perfis/gerar-ia',user:{...user,...change}}).allowed,false);
});
