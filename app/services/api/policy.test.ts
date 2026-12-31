import { test } from "node:test";
import assert from "node:assert/strict";
import { API_SCOPES, ApiError, assertApiToken, assertScope, createTokenSchema, generateApiToken, paginationSchema, productOperationKey, readBearer, tokenHash, type TokenRecord } from "./policy";
import { apiProductCreateSchema, apiSaleCreateSchema } from "./schemas";
import { createApiAdminGuard, createApiAuthentication, requireApiScope } from "../../middlewares/apiToken";
import type { Request, Response } from "express";

const now = new Date("2026-12-11T15:00:00Z");
const record = (): TokenRecord => ({
  id: "test-token", contaId: 12, criadoPorId: 42, permissoes: ["produtos:ler"],
  inicioEm: new Date("2020-01-01"), expiraEm: new Date("2099-01-01"), revogadoEm: null,
  Conta: { status: "ATIVO" }, CriadoPor: { contaId: 12, status: "ATIVO", permissao: "admin", email: "admin@example.test" },
});
function response() {
  return { code: 200, body: null as any, headers: {} as Record<string, string>,
    status(code: number) { this.code = code; return this; }, json(body: unknown) { this.body = body; return this; },
    setHeader(key: string, value: string) { this.headers[key] = value; return this; },
  };
}
test("tokens use random secrets and only a digest and short prefix are stored", () => {
  const a = generateApiToken(), b = generateApiToken();
  assert.match(a.token, /^gf_[a-f0-9]{64}$/);
  assert.notEqual(a.token, b.token);
  assert.equal(a.hash, tokenHash(a.token));
  assert.equal(a.prefixo.length, 16);
  assert.notEqual(a.hash, a.token);
});
test("API authentication rejects JWTs, query-style keys and malformed bearer values", () => {
  for (const value of [undefined, "", "Bearer jwt.eyJ.signature", "Basic gf_abc", "Bearer gf_", `Bearer ${generateApiToken().token} extra`]) {
    assert.throws(() => readBearer(value), ApiError);
  }
});
test("scheduled, expired and revoked tokens cannot authenticate, including expiry boundary", () => {
  assert.equal(assertApiToken(record(), now).contaId, 12);
  assert.throws(() => assertApiToken(null, now), ApiError);
  for (const change of [
    { inicioEm: new Date(now.getTime() + 1) }, { expiraEm: now }, { revogadoEm: now },
  ]) assert.throws(() => assertApiToken({ ...record(), ...change }, now), ApiError);
});
test("blocked accounts, inactive creators, demoted creators and a moved creator are rejected", () => {
  for (const token of [
    { ...record(), Conta: { status: "BLOQUEADO" } },
    { ...record(), Conta: { status: "INATIVO" } },
    { ...record(), CriadoPor: { ...record().CriadoPor, status: "INATIVO" } },
    { ...record(), CriadoPor: { ...record().CriadoPor, permissao: "gerente" } },
    { ...record(), CriadoPor: { ...record().CriadoPor, contaId: 99 } },
  ]) assert.throws(() => assertApiToken(token, now), ApiError);
});
test("permissions grant only the exact operation and reject wildcard or malformed records", () => {
  assert.doesNotThrow(() => assertScope(record(), "produtos:ler"));
  for (const scope of API_SCOPES.filter(scope => scope !== "produtos:ler")) assert.throws(() => assertScope(record(), scope), ApiError);
  for (const permissoes of [null, "produtos:ler", ["*"], ["produtos:*"]]) assert.throws(() => assertScope({ permissoes }, "produtos:ler"), ApiError);
});
test("token creation requires future expiry, a known permission and rejects account injection", () => {
  const valid = { nome: "Integração", permissoes: ["vendas:criar"], expiraEm: "2099-01-01T00:00:00-03:00" };
  assert.equal(createTokenSchema.parse(valid).nome, "Integração");
  for (const change of [
    { expiraEm: "2020-01-01T00:00:00Z" }, { inicioEm: "2099-02-01T00:00:00Z" },
    { expiraEm: "2099-01-01" }, { permissoes: [] }, { permissoes: ["admin"] },
    { contaId: 99 }, { criadoPorId: 99 },
  ]) assert.equal(createTokenSchema.safeParse({ ...valid, ...change }).success, false);
});
test("tenant identity comes exclusively from the authenticated token", async () => {
  const generated = generateApiToken();
  let lookedUp = "", touched = "", continued = false;
  const req = { headers: { authorization: `Bearer ${generated.token}` }, body: { contaId: 999, userId: 999 } } as Request;
  const res = response();
  await createApiAuthentication({
    findToken: async hash => { lookedUp = hash; return record(); },
    activeModule: async contaId => { assert.equal(contaId, 12); return true; },
    touch: async id => { touched = id; },
  })(req, res as unknown as Response, () => { continued = true; });
  assert.equal(continued, true);
  assert.equal(lookedUp, generated.hash);
  assert.equal(touched, "test-token");
  assert.deepEqual((req as any).customData, { contaId: 12, userId: 42, email: "admin@example.test", permissao: "admin", contaStatus: "ATIVO" });
  assert.equal(res.headers["Cache-Control"], "no-store");
});
test("authentication fails closed for inactive apps and unavailable verification", async () => {
  for (const failure of ["inactive", "unavailable"]) {
    let continued = false;
    const req = { headers: { authorization: `Bearer ${generateApiToken().token}` } } as Request;
    const res = response();
    await createApiAuthentication({
      findToken: async () => record(),
      activeModule: async () => { if (failure === "unavailable") throw new Error("database password must not leak"); return false; },
      touch: async () => assert.fail("A denied request must not update last use"),
    })(req, res as unknown as Response, () => { continued = true; });
    assert.equal(continued, false);
    assert.equal(res.code, failure === "inactive" ? 403 : 503);
    assert.doesNotMatch(JSON.stringify(res.body), /password/);
  }
});
test("revocation is checked again on every request", async () => {
  const current = record();
  const middleware = createApiAuthentication({ findToken: async () => current, activeModule: async () => true, touch: async () => {} });
  const req = { headers: { authorization: `Bearer ${generateApiToken().token}` } } as Request;
  let nextCount = 0;
  await middleware(req, response() as unknown as Response, () => { nextCount++; });
  current.revogadoEm = new Date();
  const second = response();
  await middleware(req, second as unknown as Response, () => { nextCount++; });
  assert.equal(nextCount, 1);
  assert.equal(second.code, 401);
  assert.match(second.headers["WWW-Authenticate"], /Bearer/);
});
test("scope middleware prevents a read-only token from creating sales", () => {
  const res = response();
  let continued = false;
  requireApiScope("vendas:criar")({ apiToken: record() } as any, res as unknown as Response, () => { continued = true; });
  assert.equal(continued, false);
  assert.equal(res.code, 403);
  assert.equal(res.body.error.code, "insufficient_scope");
});
test("pagination is bounded and rejects unsupported query fields", () => {
  assert.equal(paginationSchema.parse({}).pageSize, 20);
  for (const input of [{ page: -1 }, { pageSize: 101 }, { pageSize: "NaN" }, { contaId: 999 }]) assert.equal(paginationSchema.safeParse(input).success, false);
});
test("product input rejects foreign account fields and invalid decimal precision", () => {
  const valid = { nome: "Produto", preco: "9.90", estoque: "1.125" };
  assert.equal(apiProductCreateSchema.parse(valid).estoque, 1.125);
  for (const change of [{ preco: "9,90" }, { preco: "0.001" }, { estoque: -1 }, { estoque: "1.0001" }, { contaId: 99 }, { id: 99 }]) assert.equal(apiProductCreateSchema.safeParse({ ...valid, ...change }).success, false);
});
test("sale input rejects nonexistent dates, fractional quantities, duplicates and privileged fields", () => {
  const valid = { data: "2026-12-11", itens: [{ produtoId: 3, quantidade: 1, preco: "9.90" }] };
  assert.equal(apiSaleCreateSchema.parse(valid).itens[0].preco, 9.9);
  for (const change of [
    { data: "2026-02-30" }, { itens: [] }, { itens: [{ ...valid.itens[0], quantidade: 0.5 }] },
    { itens: [valid.itens[0], valid.itens[0]] }, { contaId: 99 }, { vendedorId: 99 }, { id: 99 }, { tipoDocumentoFiscal: "NFE" }, { pagamento: "GATEWAY" },
  ]) assert.equal(apiSaleCreateSchema.safeParse({ ...valid, ...change }).success, false);
});
test("product idempotency is deterministic and isolated by token", () => {
  const first = productOperationKey("token-a", "order-1");
  assert.equal(productOperationKey("token-a", "order-1"), first);
  assert.notEqual(productOperationKey("token-b", "order-1"), first);
  assert.notEqual(productOperationKey("token-a", "order-2"), first);
  assert.match(first, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/);
});
test("token management checks current administrator role and account instead of stale JWT permissions", async () => {
  for (const change of [null, { permissao: "gerente" }, { status: "INATIVO" }, { contaId: 99 }, { Contas: { status: "BLOQUEADO" } }]) {
    let nextCount = 0;
    const req = { customData: { contaId: 12, userId: 42, permissao: "root" } } as any;
    const res = response();
    const findUser = async (contaId: number, userId: number) => {
      assert.equal(contaId, 12); assert.equal(userId, 42);
      return change === null ? null : { ...record().CriadoPor, Contas: record().Conta, ...change };
    };
    await createApiAdminGuard(findUser)(req, res as unknown as Response, () => { nextCount++; });
    assert.equal(nextCount, 0); assert.equal(res.code, 403);
  }
});
test("only an active account administrator can pass the token management guard", async () => {
  for (const role of ["admin", "root"]) {
    let passed = false;
    await createApiAdminGuard(async () => ({ ...record().CriadoPor, permissao: role, Contas: record().Conta }))(
      { customData: { contaId: 12, userId: 42 } } as any, response() as unknown as Response, () => { passed = true; },
    );
    assert.equal(passed, true);
  }
});
test("support sessions and missing session identity cannot manage persistent credentials", async () => {
  for (const customData of [undefined, { contaId: 12, userId: 42, impersonacao: { sessaoId: 1, superAdminId: 2 } }]) {
    const res = response();
    await createApiAdminGuard(async () => assert.fail("Must reject before looking up a user"))({ customData } as any, res as unknown as Response, () => assert.fail("Must not continue"));
    assert.equal(res.code, customData ? 403 : 401);
  }
});

test('tokens de API perdem as ações revogadas no perfil do criador', async () => {
  const req:any={ headers:{authorization:`Bearer ${generateApiToken().token}`},originalUrl:'/api/integracao/v1/produtos' };
  const res=response();let passed=false;
  await createApiAuthentication({findToken:async()=>record(),activeModule:async()=>true,touch:async()=>undefined,creatorPermissions:async()=>['integracoes:gerenciar_tokens']})(req,res as any,()=>{passed=true});
  assert.equal(passed,true);
  passed=false;
  requireApiScope('produtos:ler')(req,res as any,()=>{passed=true});
  assert.equal(passed,false);assert.equal(res.code,403);
  const denied=response();
  await createApiAuthentication({findToken:async()=>record(),activeModule:async()=>true,touch:async()=>assert.fail('não registrar uso negado'),creatorPermissions:async()=>[]})(req,denied as any,()=>assert.fail('não autorizar'));
  assert.equal(denied.code,403);
});
