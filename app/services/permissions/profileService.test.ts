import test from 'node:test';
import assert from 'node:assert/strict';
import { AccessError, saveAccessProfile, deleteAccessProfile, resolveAssignedProfile, getProfileOptions } from './profileService';
import type { AccessUser } from './accessPolicy';

const root: AccessUser = { id: 1, contaId: 10, status: 'ATIVO', permissao: 'root' };
const standard = { id: 6, contaId: 10, nome: 'Vendedor', codigoPadrao: 'vendedor', permissoes: [], ativo: true, versao: 1, _count: { Usuarios: 0 } };
const custom = { ...standard, id: 7, nome: 'Consulta', codigoPadrao: null, permissoes: ['vendas:visualizar'] };
function setup(rows: any[] = [standard,custom]) {
  const audits: any[] = []; let defaults=0;
  const find = (where: any) => rows.find(row => Object.entries(where).every(([key,value]) => value === undefined || row[key] === value)) ?? null;
  const profile = {
    createMany: async () => { defaults++; },
    findMany: async ({where}:any) => rows.filter(row=>row.contaId===where.contaId),
    findFirst: async ({where}:any) => find(where),
    findFirstOrThrow: async ({where}:any) => { const value=find(where); if (!value) throw new Error('not found'); return value; },
    create: async ({data}:any) => { const value={ ...data, id: 99, versao: 1 }; rows.push(value); return value; },
    updateMany: async ({where,data}:any) => { const value=find(where); if (!value) return {count:0}; Object.assign(value,{...data, versao:value.versao+1}); return {count:1}; },
    delete: async ({where}:any) => { rows.splice(rows.findIndex(row=>row.id===where.id),1); },
  };
  const tx={ perfilAcesso: profile, perfilAcessoAuditoria: { create: async ({data}:any) => { audits.push(data); } } };
  const db:any={ ...tx, $transaction: async (fn:any) => fn(tx) };
  return { dependencies: { db, installedApps: async () => new Set<string>() }, rows, audits, get defaults() { return defaults; } };
}
const body = { nome: 'Operador de consulta', descricao: 'Teste', permissoes: ['vendas:visualizar'], ativo: true };
const rejectsCode = (fn: () => Promise<unknown>, code: string) => assert.rejects(fn, (error:any) => error instanceof AccessError && error.code===code);
test('somente root cria, altera e exclui perfis', async () => {
  const env=setup();
  await rejectsCode(()=>saveAccessProfile({...root,permissao:'admin'},body,undefined,env.dependencies),'root_required');
  await rejectsCode(()=>deleteAccessProfile({...root,permissao:'admin'},7,env.dependencies),'root_required');
  assert.equal(env.audits.length,0);
});
test('criação usa a conta do ator, campos permitidos e registra auditoria', async () => {
  const env=setup(); const profile=await saveAccessProfile(root,body,undefined,env.dependencies);
  assert.equal(profile.contaId,10); assert.equal(profile.codigoPadrao,undefined);
  assert.equal(env.audits[0].autorId,1); assert.equal(env.audits[0].operacao,'PERFIL_CRIADO');
  await rejectsCode(()=>saveAccessProfile(root,{...body,contaId:99},undefined,env.dependencies),'invalid_profile_fields');
  await rejectsCode(()=>saveAccessProfile(root,{...body,codigoPadrao:'root'},undefined,env.dependencies),'invalid_profile_fields');
});
test('perfis padrão são imutáveis e não podem ser excluídos', async () => {
  const env=setup();
  await rejectsCode(()=>saveAccessProfile(root,{...body,versao:1},6,env.dependencies),'default_profile_immutable');
  await rejectsCode(()=>deleteAccessProfile(root,6,env.dependencies),'default_profile_immutable');
  await rejectsCode(()=>saveAccessProfile(root,{...body,nome:'Root'},undefined,env.dependencies),'reserved_profile_name');
});
test('não edita nem exclui perfil de outra conta', async () => {
  const env=setup([{...custom,contaId:99}]);
  await rejectsCode(()=>saveAccessProfile(root,{...body,versao:1},7,env.dependencies),'profile_not_found');
  await rejectsCode(()=>deleteAccessProfile(root,7,env.dependencies),'profile_not_found');
});
test('edição exige versão atual e exclusão impede usuários vinculados', async () => {
  const env=setup([{...custom,_count:{Usuarios:1}}]);
  await rejectsCode(()=>saveAccessProfile(root,{...body,versao:0},7,env.dependencies),'profile_conflict');
  await rejectsCode(()=>deleteAccessProfile(root,7,env.dependencies),'profile_in_use');
  const result=await saveAccessProfile(root,{...body,versao:1},7,env.dependencies);
  assert.equal(result.versao,2); assert.equal(env.audits.at(-1).operacao,'PERFIL_ALTERADO');
});
test('atribuição rejeita perfil estrangeiro, inativo, root e enum desconhecido', async () => {
  for (const row of [{...custom,contaId:99},{...custom,ativo:false},{...custom,codigoPadrao:'root'}]) {
    const env=setup([row]); await assert.rejects(()=>resolveAssignedProfile(root,{perfilAcessoId:7},null,env.dependencies),AccessError);
  }
  const env=setup(); await rejectsCode(()=>resolveAssignedProfile(root,{permissao:'superadmin'},null,env.dependencies),'invalid_profile');
});
test('administrador com perfil restrito não atribui privilégios superiores', async () => {
  const actor={...root,permissao:'admin',perfilAcessoId:7,PerfilAcesso:{...custom}};
  const env=setup([{...custom},{...custom,id:8,permissoes:['usuarios:criar']}]);
  await rejectsCode(()=>resolveAssignedProfile(actor,{perfilAcessoId:8},null,env.dependencies),'privilege_escalation');
  assert.deepEqual(await resolveAssignedProfile(actor,{perfilAcessoId:7},null,env.dependencies),{permissao:'admin',perfilAcessoId:7});
});
test('root permanece ativo e protegido de alteração por terceiros', async () => {
  const env=setup();
  await rejectsCode(()=>resolveAssignedProfile({...root,id:2,permissao:'admin'},{},root,env.dependencies),'root_protected');
  await rejectsCode(()=>resolveAssignedProfile(root,{status:'INATIVO'},root,env.dependencies),'root_protected');
  assert.equal((await resolveAssignedProfile(root,{perfilAcessoId:7},root,env.dependencies)).permissao,'root');
});
test('listagem limita módulos instalados e desabilita atribuição sem acesso', async () => {
  const env=setup(); const result=await getProfileOptions({...root,permissao:'usuario'},env.dependencies);
  assert(result.modulos.every(module=>module.appCodigo===null));
  assert.equal(result.podeGerenciar,false);
  assert.equal(result.perfis.find(p=>p.id===6)?.podeAtribuir,false);
  assert.equal(env.defaults,1);
});

test('opção de gerar com IA só aparece para root com o app ativo', async () => {
  const env=setup();
  assert.equal((await getProfileOptions(root,env.dependencies)).podeGerarComIa,false);
  const active={...env.dependencies,installedApps:async()=>new Set(['core-ia'])};
  assert.equal((await getProfileOptions(root,active)).podeGerarComIa,true);
  assert.equal((await getProfileOptions({...root,permissao:'admin'},active)).podeGerarComIa,false);
});
