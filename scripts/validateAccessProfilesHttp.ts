/** Smoke test somente de leitura contra a API dev já em execução. Não imprime tokens nem dados pessoais. */
import assert from 'node:assert/strict';
import { prisma } from '../app/utils/prisma';
import { JwtUtil } from '../app/utils/jwt';
async function run() {
  const select={id:true,contaId:true,email:true,permissao:true,tokenVersion:true} as const;
  const owner=await prisma.usuarios.findFirstOrThrow({where:{status:'ATIVO',permissao:'root',Contas:{status:'ATIVO'}},select});
  const token=JwtUtil.encode({...owner,tv:owner.tokenVersion});
  const get=(path:string,bearer=token)=>fetch(`http://127.0.0.1:3000${path}`,{headers:bearer?{Authorization:`Bearer ${bearer}`}:{}});
  let checks=0;
  assert.equal((await get('/api/usuarios/perfis','')).status,401);checks++;
  const response=await get('/api/usuarios/perfis');assert.equal(response.status,200);checks++;
  const profiles=await response.json();assert(profiles.data.podeGerenciar);assert(profiles.data.perfis.filter((p:any)=>p.codigoPadrao).length===6);checks++;
  const who=await (await get('/api/usuarios/whoami')).json();
  assert(Array.isArray(who.data.permissoesEfetivas));assert(!('senha' in who.data));assert(!('tokenVersion' in who.data));checks++;
  const user=await (await get(`/api/usuarios/get/${owner.id}`)).json();assert(user.data && !('senha' in user.data));checks++;
  const account=await (await get('/api/contas/infos')).json();assert(!('chaveAcesso' in account));assert(!('certificadoPath' in account));assert((account.Usuarios??[]).every((u:any)=>!('senha' in u)));checks++;
  const basic=await prisma.usuarios.findFirst({where:{status:'ATIVO',permissao:{not:'root'},Contas:{status:'ATIVO'}},select});
  if(basic){
    const other=JwtUtil.encode({...basic,tv:basic.tokenVersion});
    const denied=await fetch('http://127.0.0.1:3000/api/usuarios/perfis',{method:'POST',headers:{Authorization:`Bearer ${other}`,'Content-Type':'application/json'},body:'{}'});
    assert.equal(denied.status,403);checks++;
    const status=await get('/api/contas/assinatura/status',other);assert.equal(status.status,200);checks++;
  }
  console.log(`${checks} verificações HTTP aprovadas na API dev.`);
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>prisma.$disconnect());
