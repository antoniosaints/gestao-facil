import { strict as assert } from "node:assert";
import { test } from "node:test";
import { criarPixManual } from "./clientePixManual";
test("PIX manual usa a chave salva e inclui o valor da seleção no payload", () => {
  const pix = criarPixManual(
    " financeiro@example.com ",
    "financeiro@example.com",
    150.5,
    "Connect Soluções",
  );
  assert.equal(pix.chave, "financeiro@example.com");
  assert.ok(pix.payload.includes("financeiro@example.com"));
  assert.ok(pix.payload.includes("150.50"));
});
test("não substitui chave das configurações por uma chave enviada no navegador", () => {
  assert.throws(() =>
    criarPixManual(null, "outra@example.com", 150, "Empresa"),
  );
  assert.throws(() =>
    criarPixManual("certa@example.com", "outra@example.com", 150, "Empresa"),
  );
});
