import assert from "node:assert/strict";
import test from "node:test";
import { buildOperationalChargeWhere } from "./chargeVisibilityService";

test("a listagem do cliente inclui vínculo direto, seleção e origens antigas dentro da conta", () => {
  const where = buildOperationalChargeWhere(9, 28);
  assert.equal(where.contaId, 9);
  assert.deepEqual(where.AND, [{ OR: [
    { clienteId: 28 },
    { clienteSelecao: { clienteId: 28 } },
    { Venda: { clienteId: 28 } },
    { LancamentoParcela: { lancamento: { clienteId: 28 } } },
    { Ordemservico: { clienteId: 28 } },
  ] }]);
  assert.ok(Array.isArray(where.NOT));
});

test("a listagem geral continua sem restringir clientes", () => {
  assert.equal(buildOperationalChargeWhere(9).AND, undefined);
});
