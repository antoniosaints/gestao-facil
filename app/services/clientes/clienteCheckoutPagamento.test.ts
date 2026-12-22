import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  registrarEscolhaCheckout,
  metodoCheckout,
} from "./clienteCheckoutPagamento";
function fixture() {
  const selection: any = {
    contaId: 9,
    clienteId: 28,
    chave: "9:abc",
    expiraEm: new Date(),
    paymentLink: "https://example.com/checkout",
    cobranca: null,
    dados: {
      total: 150,
      inicio: "2026-12-01",
      fim: "2026-12-31",
      parcelaIds: [1, 2],
      parcelas: [
        { id: 1, valor: 100 },
        { id: 2, valor: 50 },
      ],
    },
  };
  let creates = 0;
  let created: any;
  const tx: any = {
    $queryRaw: async () => [],
    cobrancaClienteSelecao: {
      findFirst: async ({ where }: any) => {
        assert.deepEqual(where, { chave: "9:abc", contaId: 9 });
        return selection;
      },
      update: async ({ data }: any) => {
        selection.cobrancaId = data.cobrancaId;
        selection.cobranca = created;
      },
    },
    parcelaFinanceiro: {
      findMany: async ({ where }: any) => {
        assert.deepEqual(where.lancamento, { contaId: 9, clienteId: 28 });
        return [{ id: 1 }, { id: 2 }];
      },
    },
    cobrancasFinanceiras: {
      create: async ({ data }: any) => {
        creates++;
        created = { id: 7, ...data };
        return created;
      },
    },
  };
  return {
    tx,
    selection,
    get creates() {
      return creates;
    },
    get created() {
      return created;
    },
  };
}
const payment = {
  id: 123,
  transaction_amount: 150,
  currency_id: "BRL",
  payment_type_id: "ticket",
  transaction_details: { external_resource_url: "https://example.com/boleto" },
};
test("somente o payment do gateway materializa a cobrança e vincula suas parcelas", async () => {
  const f = fixture();
  assert.equal(f.creates, 0);
  assert.equal(await registrarEscolhaCheckout(f.tx, 9, "CCL_abc", payment), 7);
  assert.equal(f.created.idCobranca, "123");
  assert.equal(f.created.status, "PENDENTE");
  assert.equal(f.created.externalLink, "https://example.com/boleto");
  assert.equal(f.created.clienteParcelas.create.length, 2);
  assert.equal(await registrarEscolhaCheckout(f.tx, 9, "CCL_abc", payment), 7);
  assert.equal(f.creates, 1);
});
test("moeda/total divergente ou outra tentativa não sobrescreve a cobrança existente", async () => {
  for (const patch of [{ transaction_amount: 140 }, { currency_id: "USD" }]) {
    const f = fixture();
    await assert.rejects(
      registrarEscolhaCheckout(f.tx, 9, "CCL_abc", { ...payment, ...patch }),
    );
    assert.equal(f.creates, 0);
  }
  const f = fixture();
  await registrarEscolhaCheckout(f.tx, 9, "CCL_abc", payment);
  await assert.rejects(
    registrarEscolhaCheckout(f.tx, 9, "CCL_abc", { ...payment, id: 456 }),
  );
  assert.equal(f.creates, 1);
});
test("a baixa usa o método escolhido no checkout em vez de forçar PIX", () => {
  assert.equal(metodoCheckout("ticket"), "BOLETO");
  assert.equal(metodoCheckout("credit_card"), "CARTAO");
  assert.equal(metodoCheckout("bank_transfer"), "PIX");
  assert.equal(metodoCheckout("debit_card"), "DEBITO");
});
