/** Validação de integração no banco de desenvolvimento. Todas as fixtures sofrem rollback. */
import assert from 'node:assert/strict';
import { prisma } from '../app/utils/prisma';
import { ensureDefaultAccessProfiles, getProfileOptions, saveAccessProfile, deleteAccessProfile, resolveAssignedProfile, AccessError } from '../app/services/permissions/profileService';
import { resolveUserPermissions } from '../app/services/permissions/accessPolicy';
import { createJwtAuthentication } from '../app/middlewares/auth';
import { JwtUtil } from '../app/utils/jwt';

const rollback = new Error('ROLLBACK_ACCESS_PROFILE_FIXTURES');
let checked = 0;
const check = (value: unknown) => { assert(value); checked++; };
async function run() {
  const accounts = await prisma.contas.count();
  const profiles = await prisma.perfilAcesso.count({ where: { codigoPadrao: { not: null } } });
  const usersWithoutProfile = await prisma.usuarios.count({ where: { perfilAcessoId: null } });
  check(profiles >= accounts * 6);
  check(usersWithoutProfile === 0);
  try {
    await prisma.$transaction(async tx => {
      const db = { ...tx, $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx) } as any;
      const dependencies = { db, installedApps: async () => new Set<string>() };
      const label = `access-qa-${Date.now()}`;
      const conta = await tx.contas.create({ data: { nome: label, email: `${label}@example.test`, valor: 0, data: new Date(), asaasCustomerId: label } });
      const foreign = await tx.contas.create({ data: { nome: label+'-other', email: `${label}-other@example.test`, valor: 0, data: new Date(), asaasCustomerId: label+'-other' } });
      await ensureDefaultAccessProfiles(conta.id,db);
      await ensureDefaultAccessProfiles(foreign.id,db);
      check(await tx.perfilAcesso.count({where:{contaId:conta.id}})===6);
      const rootProfile = await tx.perfilAcesso.findFirstOrThrow({where:{contaId:conta.id,codigoPadrao:'root'}});
      const root = await tx.usuarios.create({data:{nome:'QA root',email:`${label}-root@example.test`,senha:'QA_WITHOUT_LOGIN',contaId:conta.id,permissao:'root',perfilAcessoId:rootProfile.id},include:{PerfilAcesso:true}});
      const profile = await saveAccessProfile(root,{nome:'QA Consulta',permissoes:['usuarios:visualizar']},undefined,dependencies);
      const assigned = await resolveAssignedProfile(root,{perfilAcessoId:profile.id},null,dependencies);
      const user = await tx.usuarios.create({data:{nome:'QA Consulta',email:`${label}-user@example.test`,senha:'QA_WITHOUT_LOGIN',contaId:conta.id,...assigned},include:{PerfilAcesso:true,Contas:true}});
      check(resolveUserPermissions(user,new Set()).join(',')==='usuarios:visualizar');
      const options = await getProfileOptions(root,dependencies);
      check(options.perfis.length===7 && options.modulos.every(module=>!module.appCodigo));
      const foreignProfile=await tx.perfilAcesso.findFirstOrThrow({where:{contaId:foreign.id,codigoPadrao:'admin'}});
      await assert.rejects(()=>resolveAssignedProfile(root,{perfilAcessoId:foreignProfile.id},null,dependencies),AccessError);checked++;
      await assert.rejects(()=>deleteAccessProfile(root,profile.id,dependencies),AccessError);checked++;
      await assert.rejects(()=>saveAccessProfile(root,{nome:'QA unavailable',permissoes:['reservas:visualizar']},undefined,dependencies),AccessError);checked++;
      const token=JwtUtil.encode({id:user.id,email:user.email,contaId:conta.id,tv:0,permissao:'root'});
      const middleware=createJwtAuthentication({ findUser:id=>tx.usuarios.findUnique({where:{id},include:{Contas:true,PerfilAcesso:true}}),permissions:async actor=>resolveUserPermissions(actor,new Set()) });
      const request=async (url:string,method='GET')=>{
        let passed=false;const req:any={headers:{authorization:`Bearer ${token}`},method,originalUrl:url,body:{}};
        const res:any={code:200,status(code:number){this.code=code;return this},json(){return this}};
        await middleware(req,res,()=>{passed=true});return {passed,code:res.code};
      };
      check((await request('/api/usuarios')).passed);
      check((await request('/api/usuarios/salvar','POST')).code===403);
      await saveAccessProfile(root,{nome:profile.nome,permissoes:[],versao:profile.versao},profile.id,dependencies);
      check((await request('/api/usuarios')).code===403);
      await tx.usuarios.update({where:{id:user.id},data:{status:'INATIVO'}});
      check((await request('/api/usuarios/whoami')).code===401);
      check(await tx.perfilAcessoAuditoria.count({where:{contaId:conta.id}})===2);
      await tx.usuarios.delete({where:{id:user.id}});
      await deleteAccessProfile(root,profile.id,dependencies);
      check(await tx.perfilAcesso.count({where:{id:profile.id}})===0);
      throw rollback;
    }, { maxWait: 10000, timeout: 60000 });
  } catch(error) { if(error!==rollback)throw error; }
  console.log(`${checked} verificações de integração aprovadas; fixtures revertidas por rollback.`);
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>prisma.$disconnect());
