import test from "node:test";
import assert from "node:assert/strict";
import { createApiTokenRemoval } from "./tokenManagement";
import { createApiAdminGuard } from "../../middlewares/apiToken";

const own = "1a66d63b-f161-479b-9a4b-6dc31978e056";
const foreign = "861ffcbc-4426-4103-9f14-6d99d8d7375f";
function response() {
  return { code: 200, body: undefined as any, ended: false,
    status(code: number) { this.code = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    end() { this.ended = true; return this; }, setHeader() {},
  };
}
test("deleting a token removes only that credential in the authenticated account", async () => {
  const tokens = new Map([[own, 12], [foreign, 99]]);
  const handler = createApiTokenRemoval(async where => {
    if (tokens.get(where.id) !== where.contaId) return { count: 0 };
    tokens.delete(where.id); return { count: 1 };
  });
  for (const [id, expectedStatus] of [[foreign, 404], [own, 204], [own, 404]] as const) {
    const res = response();
    await handler({ params: { id }, body: { contaId: 99 }, customData: { contaId: 12 } } as any, res as any, () => {});
    assert.equal(res.code, expectedStatus);
  }
  assert.deepEqual([...tokens], [[foreign, 99]]);
});
test("malformed token ids are rejected before deletion", async () => {
  const res = response();
  await createApiTokenRemoval(async () => assert.fail("must not delete"))(
    { params: { id: "not-a-uuid" }, customData: { contaId: 12 } } as any, res as any, () => {},
  );
  assert.equal(res.code, 422);
});
test("token deletion remains restricted to active administrators outside support", async () => {
  for (const [permission, support, allowed] of [["admin", false, true], ["gerente", false, false], ["admin", true, false]] as const) {
    let deleted = false;
    const req = { params: { id: own }, customData: { contaId: 12, userId: 42, ...(support ? { impersonacao: {} } : {}) } } as any;
    const res = response();
    let passed = false;
    await createApiAdminGuard(async () => ({ contaId: 12, status: "ATIVO", permissao: permission, Contas: { status: "ATIVO" } }))(req, res as any, () => { passed = true; });
    if (passed) await createApiTokenRemoval(async () => { deleted = true; return { count: 1 }; })(req, res as any, () => {});
    assert.equal(deleted, allowed);
    assert.equal(res.code, allowed ? 204 : 403);
  }
});
