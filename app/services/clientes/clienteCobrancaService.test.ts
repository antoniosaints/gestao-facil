import { strict as assert } from "node:assert";
import { test } from "node:test";
import { gerarLinkCobrancaCliente } from "./clienteCobrancaService";
const input = {
  inicio: "2026-12-01",
  fim: "2026-12-31",
  parcelaIds: [1, 2],
  chave: "be48a9d0-5829-4b54-b859-4f473bc39800",
};
function fixture() {
  const records = new Map<string, any>();
  const preferences: any[] = [];
  let creates = 0;
  let financialCreates = 0;
  const db: any = {
    $queryRaw: async () => [],
    $transaction: async (fn: any) => fn(db),
    clientesFornecedores: {
      findFirst: async ({ where }: any) => {
        assert.deepEqual(where, { id: 28, contaId: 9 });
        return { id: 28, nome: "Cliente", email: "test@example.com" };
      },
    },
    parcelaFinanceiro: {
      findMany: async ({ where }: any) => {
        assert.deepEqual(where.id.in, [1, 2]);
        assert.equal(where.lancamento.contaId, 9);
        assert.equal(where.lancamento.clienteId, 28);
        return [
          { id: 1, valor: 100, lancamento: { descricao: "Manutenção" } },
          { id: 2, valor: 50, lancamento: { descricao: "Consultoria" } },
        ];
      },
    },
    cobrancasFinanceiras: {
      findFirst: async () => null,
      create: async () => {
        financialCreates++;
        throw new Error("Não pode criar cobrança antes do pagamento");
      },
    },
    cobrancaClienteSelecao: {
      findUnique: async ({ where }: any) => records.get(where.chave),
      findMany: async () => [...records.values()],
      create: async ({ data }: any) => {
        creates++;
        const item = {
          ...data,
          cobrancaId: null,
          paymentLink: null,
          preferenciaId: null,
        };
        records.set(data.chave, item);
        return item;
      },
      update: async ({ where, data }: any) =>
        Object.assign(records.get(where.chave), data),
    },
  };
  const deps = {
    db,
    assertAllowed: async () => {},
    moduleActive: async () => true,
    gateway: async () =>
      ({
        preference: {
          create: async (args: any) => {
            preferences.push(args);
            return {
              id: "preference-1",
              init_point: "https://example.com/checkout",
            };
          },
        },
      }) as any,
  };
  return {
    deps,
    preferences,
    get creates() {
      return creates;
    },
    get financialCreates() {
      return financialCreates;
    },
  };
}
test("gera somente preferência de checkout; não cria cobrança nem payment PIX", async () => {
  const f = fixture();
  const first = await gerarLinkCobrancaCliente(9, 28, input, f.deps);
  assert.equal(first.total, 150);
  assert.equal(first.paymentLink, "https://example.com/checkout");
  assert.equal(first.selecaoChave, `9:${input.chave}`);
  assert.equal("id" in first, false);
  assert.equal(f.financialCreates, 0);
  assert.equal(f.creates, 1);
  assert.equal(f.preferences[0].requestOptions.idempotencyKey, input.chave);
  assert.equal(
    f.preferences[0].body.items.reduce(
      (sum: number, p: any) => sum + p.unit_price * p.quantity,
      0,
    ),
    150,
  );
  assert.equal(f.preferences[0].body.payment_methods, undefined);
  assert.equal(
    f.preferences[0].body.external_reference,
    `conta:9|cobranca:CCL_${input.chave}|tipo:link`,
  );
  assert.deepEqual(await gerarLinkCobrancaCliente(9, 28, input, f.deps), first);
  assert.equal(f.preferences.length, 1);
});
test("reabertura da mesma seleção recupera checkout; sobreposição diferente é conflito", async () => {
  const f = fixture();
  await gerarLinkCobrancaCliente(9, 28, input, f.deps);
  await gerarLinkCobrancaCliente(
    9,
    28,
    { ...input, chave: "ccbab29b-1e24-40d5-b399-e5cdf79f2f73" },
    f.deps,
  );
  assert.equal(f.creates, 1);
  assert.equal(f.preferences.length, 1);
  await assert.rejects(
    gerarLinkCobrancaCliente(
      9,
      28,
      {
        ...input,
        inicio: "2026-11-01",
        chave: "ccbab29b-1e24-40d5-b399-e5cdf79f2f74",
      },
      f.deps,
    ),
  );
});
test("timeout recupera a mesma intenção e preferência sem cobrança antecipada", async () => {
  const f = fixture();
  let count = 0;
  const original = f.deps.gateway;
  f.deps.gateway = async () => {
    const mp = await original();
    const create = mp.preference.create;
    mp.preference.create = async (args: any) => {
      if (count++ === 0) throw new Error("Timeout");
      return create(args);
    };
    return mp;
  };
  await assert.rejects(gerarLinkCobrancaCliente(9, 28, input, f.deps));
  await gerarLinkCobrancaCliente(9, 28, input, f.deps);
  assert.equal(f.creates, 1);
  assert.equal(f.financialCreates, 0);
  assert.equal(f.preferences[0].requestOptions.idempotencyKey, input.chave);
});
test("app inativo impede gerar checkout sem reservar valores", async () => {
  const f = fixture();
  f.deps.moduleActive = async () => false;
  await assert.rejects(gerarLinkCobrancaCliente(9, 28, input, f.deps));
  assert.equal(f.creates, 0);
});

function pixFixture() {
  const f = fixture();
  const payments: any[] = [];
  const charges = new Map<number, any>();
  const db = f.deps.db;
  const findUnique = db.cobrancaClienteSelecao.findUnique;
  db.cobrancaClienteSelecao.findFirst = async ({ where }: any) => {
    const all = await db.cobrancaClienteSelecao.findMany({});
    const s = where.chave ? await findUnique({ where }) : all.find((s: any) => s.cobrancaId === where.cobrancaId);
    return s ? { ...s, cobranca: charges.get(s.cobrancaId) } : null;
  };
  db.cobrancasFinanceiras.findFirst = async ({ where }: any) => where.id ? charges.get(where.id) : null;
  db.cobrancasFinanceiras.create = async ({ data }: any) => {
    const charge = { id: 11, ...data };
    charges.set(11, charge);
    return charge;
  };
  f.deps.gateway = async () => ({
    payment: { create: async (args: any) => {
      payments.push(args);
      return { id: 123, currency_id: "BRL", transaction_amount: 150, status: "pending",
        date_of_expiration: new Date(Date.now() + 86400000).toISOString(),
        point_of_interaction: { transaction_data: { qr_code: "pix-payload", ticket_url: "https://example.com/pix" } } };
    } },
  }) as any;
  return { ...f, payments, charges };
}

test("gera PIX real para a seleção com total do servidor, vínculos e chave idempotente", async () => {
  const f = pixFixture();
  const result = await gerarLinkCobrancaCliente(9, 28, { ...input, tipo: "PIX" }, f.deps);
  assert.equal(result.id, 11);
  assert.equal(result.pixCopiaCola, "pix-payload");
  assert.equal(f.payments[0].body.transaction_amount, 150);
  assert.equal(f.payments[0].body.payment_method_id, "pix");
  assert.equal(f.payments[0].requestOptions.idempotencyKey, input.chave);
  assert.equal(f.payments[0].body.external_reference, `conta:9|cobranca:CCL_${input.chave}|tipo:pix`);
  assert.equal(f.charges.get(11).status, "PENDENTE");
  assert.deepEqual(f.charges.get(11).clienteParcelas.create, [{ parcelaId: 1, valor: 100 }, { parcelaId: 2, valor: 50 }]);
  await gerarLinkCobrancaCliente(9, 28, { ...input, tipo: "PIX" }, f.deps);
  assert.equal(f.payments.length, 1);
});

test("não converte uma reserva de checkout existente em PIX nem duplica a cobrança", async () => {
  const f = fixture();
  await gerarLinkCobrancaCliente(9, 28, input, f.deps);
  await assert.rejects(gerarLinkCobrancaCliente(9, 28, { ...input, tipo: "PIX" }, f.deps));
});

test("PIX não é criado se o saldo mudou após reservar a seleção", async () => {
  const f = pixFixture();
  let reads = 0;
  const find = f.deps.db.parcelaFinanceiro.findMany;
  f.deps.db.parcelaFinanceiro.findMany = async (args: any) => {
    const rows = await find(args);
    return ++reads > 1 ? rows.map((p: any) => ({ ...p, valorPago: 20 })) : rows;
  };
  await assert.rejects(gerarLinkCobrancaCliente(9, 28, { ...input, tipo: "PIX" }, f.deps), /valores.*mudaram/);
  assert.equal(f.payments.length, 0);
});

test("recupera o PIX ativo da mesma seleção ao reabrir, sem criar outro pagamento", async () => {
  const f = pixFixture();
  const first = await gerarLinkCobrancaCliente(9, 28, { ...input, tipo: "PIX" }, f.deps);
  f.deps.db.cobrancasFinanceiras.findFirst = async ({ where }: any) => where.id ? f.charges.get(where.id) : { id: 11 };
  const recovered = await gerarLinkCobrancaCliente(9, 28, { ...input, tipo: "PIX", chave: "ccbab29b-1e24-40d5-b399-e5cdf79f2f73" }, f.deps);
  assert.equal(recovered.id, first.id);
  assert.equal(recovered.pixCopiaCola, first.pixCopiaCola);
  assert.equal(f.payments.length, 1);
});
