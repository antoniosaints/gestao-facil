import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteOperationalCharge } from "./deleteOperationalCharge";

function fixture(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const charge: any = {
    id: 7,
    contaId: 9,
    gateway: "mercadopago",
    idCobranca: "CCP_example",
    externalLink: "https://example.invalid/checkout",
    status: "PENDENTE",
    observacao: "Parcela",
    ...overrides,
  };
  let liquidada = false;
  let missing = false;
  let root = false;
  let count = 1;
  let selecaoVinculada = true;
  let parcelaVinculada = selecaoVinculada;
  const db: any = {
    $transaction: async (fn: any) => fn(db),
    $queryRaw: async (query: any) => {
      calls.push("lock");
      assert.deepEqual(query.values, [7, 9]);
      return [];
    },
    usuarios: {
      findFirst: async ({ where }: any) => {
        assert.deepEqual(where, { id: 3, contaId: 9 });
        return { permissao: root ? "root" : "admin" };
      },
    },
    cobrancasFinanceiras: {
      findFirst: async ({ where }: any) => {
        assert.deepEqual(where, { id: 7, contaId: 9 });
        return missing ? null : charge;
      },
      deleteMany: async ({ where }: any) => {
        calls.push("delete");
        if (selecaoVinculada || parcelaVinculada) {
          throw Object.assign(new Error("Foreign key constraint"), {
            code: "P2003",
          });
        }
        assert.deepEqual(where, {
          id: 7,
          contaId: 9,
          status: charge.status,
          idCobranca: charge.idCobranca,
        });
        return { count };
      },
    },
    cobrancaClienteParcela: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.cobrancaId, 7);
        return liquidada ? { parcelaId: 1 } : null;
      },
      deleteMany: async ({ where }: any) => {
        assert.deepEqual(where, { cobrancaId: 7 });
        calls.push("parcelas-vinculo");
        parcelaVinculada = false;
      },
    },
    cobrancaClienteSelecao: {
      deleteMany: async ({ where }: any) => {
        assert.deepEqual(where, { cobrancaId: 7 });
        calls.push("selecao");
        selecaoVinculada = false;
      },
    },
  };
  return {
    db,
    calls,
    charge,
    setLiquidada: () => {
      liquidada = true;
    },
    setMissing: () => {
      missing = true;
    },
    setRoot: () => {
      root = true;
    },
    setConflict: () => {
      count = 0;
    },
  };
}

test("deletes a pending checkout with tenant lock and clears only reservation relations first", async () => {
  const f = fixture();
  await deleteOperationalCharge(f.db, 9, 3, 7);
  assert.deepEqual(f.calls, ["lock", "selecao", "parcelas-vinculo", "delete"]);
});
test("clears restrictive legacy relations even when the checkout URL was never saved", async () => {
  const f = fixture({ externalLink: null });
  f.setRoot();
  await deleteOperationalCharge(f.db, 9, 3, 7);
  assert.deepEqual(f.calls, ["lock", "selecao", "parcelas-vinculo", "delete"]);
});

test("does not allow deleting a paid charge even for root", async () => {
  const f = fixture({ status: "EFETIVADO" });
  f.setRoot();
  await assert.rejects(deleteOperationalCharge(f.db, 9, 3, 7), {
    status: 409,
    code: "charge_delete_blocked",
  });
  assert.deepEqual(f.calls, ["lock"]);
});
test("rejects pending payment IDs even if they expose a URL", async () => {
  const f = fixture({ idCobranca: "13556261357" });
  await assert.rejects(deleteOperationalCharge(f.db, 9, 3, 7), { status: 409 });
  assert.deepEqual(f.calls, ["lock"]);
});
test("does not clear links that have settled an installment", async () => {
  const f = fixture();
  f.setLiquidada();
  await assert.rejects(deleteOperationalCharge(f.db, 9, 3, 7), {
    status: 409,
    code: "charge_already_settled",
  });
  assert.deepEqual(f.calls, ["lock"]);
});
test("keeps internal plan charges protected", async () => {
  const f = fixture({ moduloOnContaAtual: { id: 1 } });
  await assert.rejects(deleteOperationalCharge(f.db, 9, 3, 7), { status: 403 });
  assert.deepEqual(f.calls, ["lock"]);
});
test("returns not found for a charge outside the tenant", async () => {
  const f = fixture();
  f.setMissing();
  await assert.rejects(deleteOperationalCharge(f.db, 9, 3, 7), { status: 404 });
  assert.deepEqual(f.calls, ["lock"]);
});
test("clears restrictive relations of canceled numeric payments before deleting", async () => {
  const f = fixture({ status: "CANCELADO", idCobranca: "13556261357" });
  await deleteOperationalCharge(f.db, 9, 3, 7);
  assert.deepEqual(f.calls, ["lock", "selecao", "parcelas-vinculo", "delete"]);
});

test("clears relations of refunded numeric payments even without a checkout URL", async () => {
  const f = fixture({
    status: "ESTORNADO",
    idCobranca: "197585673878",
    externalLink: null,
  });
  await deleteOperationalCharge(f.db, 9, 3, 7);
  assert.deepEqual(f.calls, ["lock", "selecao", "parcelas-vinculo", "delete"]);
});

test("protects settled installment relations also for canceled or refunded payments", async () => {
  for (const status of ["CANCELADO", "ESTORNADO"]) {
    const f = fixture({ status, idCobranca: "197585673878" });
    f.setLiquidada();
    await assert.rejects(deleteOperationalCharge(f.db, 9, 3, 7), {
      status: 409,
      code: "charge_already_settled",
    });
    assert.deepEqual(f.calls, ["lock"]);
  }
});

test("retains the existing root exception for pending numeric payments with restrictive relations", async () => {
  const f = fixture({ status: "PENDENTE", idCobranca: "197585673878" });
  f.setRoot();
  await deleteOperationalCharge(f.db, 9, 3, 7);
  assert.deepEqual(f.calls, ["lock", "selecao", "parcelas-vinculo", "delete"]);
});
test("does not report success when the guarded delete finds a changed record", async () => {
  const f = fixture();
  f.setConflict();
  await assert.rejects(deleteOperationalCharge(f.db, 9, 3, 7), {
    status: 409,
    code: "charge_changed",
  });
});
