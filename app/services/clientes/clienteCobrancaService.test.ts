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
