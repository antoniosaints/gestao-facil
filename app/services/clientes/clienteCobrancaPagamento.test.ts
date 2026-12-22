import { strict as assert } from "node:assert";
import { test } from "node:test";
import { aplicarPagamentoSelecao } from "./clienteCobrancaPagamento";

function fixture() {
  const parcelas = [
    {
      id: 1,
      valor: 100,
      valorPago: null,
      pago: false,
      ignorado: false,
      dataPagamento: null,
      lancamentoId: 20,
      lancamento: { contaId: 9, ignorado: false },
    },
    {
      id: 2,
      valor: 50,
      valorPago: null,
      pago: false,
      ignorado: false,
      dataPagamento: null,
      lancamentoId: 21,
      lancamento: { contaId: 9, ignorado: false },
    },
  ] as any[];
  const charge: any = {
    id: 7,
    contaId: 9,
    Uid: "CCP_example",
    idCobranca: "123",
    valor: 150,
    status: "PENDENTE",
    clienteParcelas: parcelas.map((p) => ({
      parcelaId: p.id,
      valor: p.valor,
      liquidadaEm: null,
      parcela: p,
    })),
  };
  const writes: any[] = [];
  const tx: any = {
    $queryRaw: async () => [],
    cobrancasFinanceiras: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.contaId, 9);
        return charge;
      },
      update: async ({ data }: any) => {
        Object.assign(charge, data);
        writes.push(data);
      },
    },
    parcelaFinanceiro: {
      findMany: async ({ where }: any) => {
        assert.equal(where.lancamento.contaId, 9);
        return parcelas;
      },
      update: async ({ where, data }: any) => {
        Object.assign(parcelas.find((p) => p.id === where.id)!, data);
        writes.push(data);
      },
    },
    cobrancaClienteParcela: {
      update: async ({ where, data }: any) =>
        Object.assign(
          charge.clienteParcelas.find(
            (p: any) => p.parcelaId === where.cobrancaId_parcelaId.parcelaId,
          ),
          data,
        ),
    },
  };
  return { tx, charge, parcelas, writes };
}
const event = {
  id: 123,
  status: "approved",
  transaction_amount: 150,
  currency_id: "BRL",
};
test("cobrança de saldo parcial preserva o valor anterior em caso de estorno", async () => {
  const f = fixture();
  const anterior = new Date("2026-12-10T15:00:00Z");
  Object.assign(f.parcelas[0], {
    valorPago: 30,
    dataPagamento: anterior,
    formaPagamento: "DINHEIRO",
  });
  f.charge.clienteParcelas[0].valor = 70;
  f.charge.valor = 120;
  f.charge.clienteSelecao = {
    dados: {
      parcelas: [
        {
          id: 1,
          valorOriginal: 100,
          valorPagoAnterior: 30,
          dataPagamentoAnterior: anterior.toISOString(),
          formaPagamentoAnterior: "DINHEIRO",
        },
      ],
    },
  };
  const partial = { ...event, transaction_amount: 120 };
  await aplicarPagamentoSelecao(f.tx, 9, 7, partial, "PIX");
  assert.equal(f.parcelas[0].valorPago, 100);
  await aplicarPagamentoSelecao(
    f.tx,
    9,
    7,
    { ...partial, status: "refunded" },
    "PIX",
  );
  assert.equal(f.parcelas[0].valorPago, 30);
  assert.equal(f.parcelas[0].dataPagamento.getTime(), anterior.getTime());
  assert.equal(f.parcelas[0].formaPagamento, "DINHEIRO");
});
test("um pagamento confirmado baixa todas as parcelas uma única vez", async () => {
  const f = fixture();
  const now = new Date("2026-12-21T15:00:00Z");
  assert.deepEqual(
    await aplicarPagamentoSelecao(f.tx, 9, 7, event, "PIX", now),
    [20, 21],
  );
  assert.equal(f.charge.status, "EFETIVADO");
  assert.equal(
    f.parcelas.every((p) => p.pago && p.dataPagamento === now),
    true,
  );
  assert.equal(f.parcelas[1].valorPago, 50);
  const count = f.writes.length;
  assert.deepEqual(
    await aplicarPagamentoSelecao(f.tx, 9, 7, event, "PIX", now),
    [],
  );
  assert.equal(f.writes.length, count);
});
test("pagamento pendente/autorizado não dá baixa", async () => {
  for (const status of ["pending", "authorized"]) {
    const f = fixture();
    await aplicarPagamentoSelecao(f.tx, 9, 7, { ...event, status }, "PIX");
    assert.equal(f.writes.length, 0);
  }
});
test("rejeita valor, moeda, pagamento ou saldo alterados", async () => {
  for (const patch of [
    { transaction_amount: 149 },
    { currency_id: "USD" },
    { id: 321 },
  ]) {
    const f = fixture();
    await assert.rejects(
      aplicarPagamentoSelecao(f.tx, 9, 7, { ...event, ...patch }, "PIX"),
    );
    assert.equal(f.writes.length, 0);
  }
  for (const patch of [{ pago: true }, { valor: 90 }, { ignorado: true }]) {
    const f = fixture();
    Object.assign(f.parcelas[0], patch);
    await assert.rejects(aplicarPagamentoSelecao(f.tx, 9, 7, event, "PIX"));
  }
});
test("estorno reabre somente as baixas deste pagamento e é idempotente", async () => {
  const f = fixture();
  await aplicarPagamentoSelecao(f.tx, 9, 7, event, "PIX");
  assert.deepEqual(
    await aplicarPagamentoSelecao(
      f.tx,
      9,
      7,
      { ...event, status: "refunded" },
      "PIX",
    ),
    [20, 21],
  );
  assert.equal(f.charge.status, "ESTORNADO");
  assert.equal(
    f.parcelas.every((p) => !p.pago && p.valorPago === null),
    true,
  );
  const count = f.writes.length;
  await aplicarPagamentoSelecao(
    f.tx,
    9,
    7,
    { ...event, status: "refunded" },
    "PIX",
  );
  assert.equal(f.writes.length, count);
  await aplicarPagamentoSelecao(f.tx, 9, 7, event, "PIX");
  assert.equal(f.charge.status, "ESTORNADO");
});
test("não estorna uma baixa manual posterior ao pagamento", async () => {
  const f = fixture();
  await aplicarPagamentoSelecao(
    f.tx,
    9,
    7,
    event,
    "PIX",
    new Date("2026-12-21T15:00:00Z"),
  );
  f.parcelas[0].dataPagamento = new Date("2026-12-21T16:00:00Z");
  await assert.rejects(
    aplicarPagamentoSelecao(
      f.tx,
      9,
      7,
      { ...event, status: "refunded" },
      "PIX",
    ),
  );
});
test("estorno solicitado pelo painel ainda reabre as baixas quando o status já foi atualizado", async () => {
  const f = fixture();
  await aplicarPagamentoSelecao(f.tx, 9, 7, event, "PIX");
  f.charge.status = "ESTORNADO";
  assert.deepEqual(
    await aplicarPagamentoSelecao(
      f.tx,
      9,
      7,
      { ...event, status: "refunded" },
      "PIX",
    ),
    [20, 21],
  );
  assert.equal(
    f.parcelas.every((p) => !p.pago),
    true,
  );
});
