import assert from "node:assert/strict";
import test, { after } from "node:test";
import { redisConnecion } from "../../utils/redis";
import { gerarCobrancaMercadoPagoPix, gerarCobrancaMercadoPagoLink } from "../../controllers/financeiro/mercadoPago/gerarCobranca";
import { parseMercadoPagoChargeReference, buildMercadoPagoLinkChargeData } from "./mercadoPagoChargeReference";

const body = { type: "PIX" as const, value: 150, gateway: "mercadopago" as const, clienteId: 28 };
after(() => redisConnecion.disconnect());
const parametros = { contaId: 9, emailAvisos: "loja@example.com" } as any;
function fixture(cliente: any = { id: 28, email: "cliente@example.com" }) {
  const records: any[] = [];
  const requests: any[] = [];
  const executor: any = {
    clientesFornecedores: { findFirst: async ({ where }: any) => { assert.deepEqual(where, { id: 28, contaId: 9 }); return cliente; } },
    cobrancasFinanceiras: { create: async ({ data }: any) => { records.push(data); return { id: 71, ...data }; } },
  };
  const mp: any = {
    payment: { create: async (input: any) => { requests.push(input); return { id: 101, point_of_interaction: { transaction_data: { ticket_url: "https://example.invalid/pix", qr_code: "PIX_SIMULADO" } } }; } },
    preference: { create: async (input: any) => { requests.push(input); return { id: "pref-101", init_point: "https://example.invalid/link" }; } },
  };
  return { executor, mp, records, requests };
}
test("PIX criado no perfil persiste o cliente enviado mesmo sem venda, parcela ou OS", async () => {
  const f = fixture();
  const result = await gerarCobrancaMercadoPagoPix(f.mp, body, parametros, f.executor);
  assert.equal(result.chargeId, 71);
  assert.equal(f.records[0].clienteId, 28);
  assert.equal(f.records[0].contaId, 9);
  assert.equal(f.records[0].vendaId, null);
  assert.equal(f.records[0].lancamentoId, null);
});
test("link avulso transporta o cliente até o registro feito pelo webhook", async () => {
  const f = fixture();
  await gerarCobrancaMercadoPagoLink(f.mp, { ...body, type: "LINK" }, parametros, f.executor);
  assert.equal(f.records.length, 0);
  const reference = parseMercadoPagoChargeReference(f.requests[0].body.external_reference)!;
  assert.equal(reference.clienteId, 28);
  assert.equal(buildMercadoPagoLinkChargeData(101, { transaction_amount: 150 }, reference).clienteId, 28);
});
test("cliente que não pertence à conta bloqueia a geração antes de acionar o gateway", async () => {
  const f = fixture(null);
  await assert.rejects(gerarCobrancaMercadoPagoPix(f.mp, body, parametros, f.executor), /Cliente não encontrado nesta conta/);
  assert.equal(f.records.length, 0);
  assert.equal(f.requests.length, 0);
});
