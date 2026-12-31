import test from 'node:test';
import assert from 'node:assert/strict';
import { createJwtAuthentication } from '../../middlewares/auth';
import { resolveUserPermissions } from './accessPolicy';

const claims = { id: 1, contaId: 10, tv: 0, permissao: 'root' };
const actor = () => ({ id: 1, contaId: 10, email: 'test@example.test', permissao: 'admin', status: 'ATIVO', tokenVersion: 0, Contas: { status: 'ATIVO' }, perfilAcessoId: 7, PerfilAcesso: { id: 7, contaId: 10, nome: 'Consulta', codigoPadrao: null, permissoes: ['usuarios:visualizar'], ativo: true, versao: 1 } });
async function execute(changes: Record<string,unknown> = {}, token: any = claims, url = '/api/usuarios', method = 'GET', permissionFailure = false) {
  let next = false;
  const req: any = { headers: { authorization: 'Bearer opaque' }, method, originalUrl: url, body: {} };
  const res: any = { code: 200, body: null, status(code: number) { this.code = code; return this; }, json(body: unknown) { this.body = body; return this; } };
  await createJwtAuthentication({ verify: () => token, findUser: async () => ({ ...actor(), ...changes }), findSupportSession: async () => null,
    permissions: async user => { if (permissionFailure) throw new Error('test authorization unavailable'); return resolveUserPermissions(user, new Set()); },
  })(req,res,() => { next = true; });
  return { next, req, res };
}
test('JWT antigo não conserva papel nem permissões revogadas', async () => {
  const allowed = await execute({}, claims, '/api/usuarios/perfis');
  assert.equal(allowed.res.code, 403);
  const denied = await execute({ PerfilAcesso: { ...actor().PerfilAcesso, permissoes: [] } });
  assert.equal(denied.res.code, 403);
});
test('middleware usa identidade atual e a conta do banco', async () => {
  const route = '/api/usuarios';
  const result = await execute({},claims,route);
  assert.equal(result.next,true);
  assert.equal(result.req.customData.permissao,'admin');
  assert.deepEqual(result.req.customData.permissoes,['usuarios:visualizar']);
  for (const change of [{ status: 'INATIVO' },{ contaId: 99 },{ tokenVersion: 1 }]) assert.equal((await execute(change)).res.code,401);
});
test('sessão de suporte encerrada, token ausente e falha de autorização bloqueiam', async () => {
  assert.equal((await execute({}, { ...claims, imp: true, impSessao: 22, impBy: 99 })).res.code,401);
  assert.equal((await execute({},null)).res.code,401);
  assert.equal((await execute({},claims,'/api/usuarios','GET',true)).res.code,503);
});
test('perfil inativo ou de outra conta não acessa rota privada', async () => {
  for (const change of [{ ativo: false },{ contaId: 99 }]) assert.equal((await execute({ PerfilAcesso: { ...actor().PerfilAcesso, ...change } })).res.code,403);
});
