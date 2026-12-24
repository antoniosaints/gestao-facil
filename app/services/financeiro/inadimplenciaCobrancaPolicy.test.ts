import assert from "node:assert/strict";
import { test } from "node:test";
import { totaisCobrancaCliente } from "./inadimplenciaCobrancaPolicy";
import { applyMensagemTemplate } from "./inadimplenciaLembretePolicy";

test("totais consideram baixa parcial, pago sem valorPago, dia civil e parcelas futuras", () => {
  const totais = totaisCobrancaCliente([
    { valor: "100.50", valorPago: "25.10", pago: false, vencimento: new Date("2026-12-01T03:00:00Z") },
    { valor: 80, valorPago: null, pago: true, vencimento: new Date("2026-12-01T03:00:00Z") },
    { valor: 50, valorPago: 10, pago: false, vencimento: new Date("2027-01-01T03:00:00Z") },
    { valor: 20, valorPago: null, pago: false, vencimento: new Date("2026-12-24T03:00:00Z") },
  ], new Date("2026-12-24T12:00:00Z"));
  assert.deepEqual(totais, { totalPago: 115.1, totalAtrasado: 75.4 });
});

test("novas variáveis respeitam caixa e documento ausente não vira undefined", () => {
  const text = applyMensagemTemplate("{totalAtrasado} | {TOTALPAGO} | {cpfCliente} | {desconhecida}", {
    cliente: "Ana", descricao: "Venda", valor: "R$ 10,00", valorparcela: "R$ 10,00",
    vencimento: "01/12/2026", parcela: "1", totalparcelas: "1", situacao: "atrasada",
    totalatrasado: "R$ 10,00", totalpago: "R$ 5,00", cpfcliente: "",
  });
  assert.equal(text, "R$ 10,00 | R$ 5,00 |  | {desconhecida}");
});
