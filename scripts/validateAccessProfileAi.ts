/** Uma geração real, sem salvar ou atribuir perfis e sem imprimir informações da conta. */
import assert from 'node:assert/strict';
import { prisma } from '../app/utils/prisma';
import { JwtUtil } from '../app/utils/jwt';
import { PERMISSION_BY_KEY } from '../app/services/permissions/catalog';

async function run() {
  const select={id:true,contaId:true,email:true,tokenVersion:true,permissao:true} as const;
  const actor=await prisma.usuarios.findFirst({where:{status:'ATIVO',permissao:'root',Contas:{status:'ATIVO',moduloOnContas:{some:{status:'ATIVO',Modulos:{codigo:'core-ia',status:true}}}}},select});
  if(!actor)throw new Error('Nenhum usuário root de conta ativa com CORE IA ativo foi encontrado para o teste real.');
  const headers={Authorization:`Bearer ${JwtUtil.encode({...actor,tv:actor.tokenVersion})}`,'Content-Type':'application/json'};
  const before=await prisma.perfilAcesso.count({where:{contaId:actor.contaId}});
  const result=await fetch('http://127.0.0.1:3000/api/usuarios/perfis/gerar-ia',{method:'POST',headers,signal:AbortSignal.timeout(90_000),body:JSON.stringify({necessidade:'Vendedor que consulta e cria vendas e cadastra clientes. Não pode excluir vendas, estornar pagamentos nem visualizar o financeiro.'})});
  if(result.status!==200){const error=await result.json();throw new Error(`Geração retornou HTTP ${result.status}: ${error.code||error.error?.code||'indisponível'}`)}
  const {data}=await result.json();
  assert(typeof data.nome==='string'&&data.nome.length>0);assert(Array.isArray(data.permissoes)&&data.permissoes.length>0);
  assert(data.permissoes.every((key:string)=>PERMISSION_BY_KEY.has(key)&&!PERMISSION_BY_KEY.get(key)!.somenteRoot));
  assert(!data.permissoes.includes('vendas:excluir'));assert(!data.permissoes.includes('vendas:estornar'));
  assert(!data.permissoes.includes('financeiro:visualizar'));assert(!data.permissoes.includes('financeiro:painel'));
  assert.equal(await prisma.perfilAcesso.count({where:{contaId:actor.contaId}}),before);
  console.log(`Geração real aprovada: ${data.permissoes.length} ações válidas, respeitando as restrições solicitadas; nenhum perfil salvo ou atribuído.`);
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>prisma.$disconnect());
