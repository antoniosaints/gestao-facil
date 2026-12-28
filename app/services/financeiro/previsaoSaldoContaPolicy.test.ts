import assert from "node:assert/strict";
import { test } from "node:test";
import { calcularPendenciasMesPorConta, periodoPrevisaoConta } from "./previsaoSaldoContaPolicy";

const periodo = periodoPrevisaoConta("2026-12")!;
const parcela = (overrides: Record<string, unknown> = {}) => ({
  contaFinanceira: 1, valor: "100.10", pago: false,
  vencimento: new Date("2026-12-15T03:00:00Z"),
  lancamento: { tipo: "RECEITA" as const, contasFinanceiroId: 2 }, ...overrides,
});

test("valida o mês opcional e delimita o mês civil de Brasília, inclusive ano novo e fevereiro bissexto", () => {
  assert.equal(periodoPrevisaoConta(undefined), undefined);
  for (const invalid of [null, "", "2026-00", "2026-13", "2026-2", "2026-12-01", [], {}, "0000-01"]) {
    assert.throws(() => periodoPrevisaoConta(invalid), { code: "MES_PREVISAO_INVALIDO", status: 400 });
  }
  assert.equal(periodo.inicio.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(periodo.fim.toISOString(), "2027-01-01T02:59:59.999Z");
  assert.equal(periodoPrevisaoConta("2028-02")!.fim.toISOString(), "2028-03-01T02:59:59.999Z");
});

test("agrega centavos, mantém a conta da parcela e usa a conta do lançamento somente como fallback", () => {
  const totais = calcularPendenciasMesPorConta([
    parcela(), parcela({ valor: "0.20" }),
    parcela({ valor: "30.05", lancamento: { tipo: "DESPESA", contasFinanceiroId: 2 } }),
    parcela({ contaFinanceira: null, valor: "40.25" }),
    parcela({ contaFinanceira: null, lancamento: { tipo: "RECEITA", contasFinanceiroId: null } }),
  ], periodo);
  assert.deepEqual(totais.get(1), { entradasPendentesMes: 100.3, saidasPendentesMes: 30.05, variacao: 70.25 });
  assert.deepEqual(totais.get(2), { entradasPendentesMes: 40.25, saidasPendentesMes: 0, variacao: 40.25 });
});

test("conta apenas pendências do mês, incluindo vencidas, sem repetir baixas ou pagamentos legados do cartão", () => {
  const totais = calcularPendenciasMesPorConta([
    parcela({ vencimento: periodo.inicio }), parcela({ vencimento: periodo.fim }),
    parcela({ vencimento: new Date(periodo.inicio.getTime() - 1) }),
    parcela({ vencimento: new Date(periodo.fim.getTime() + 1) }),
    parcela({ pago: true }),
    parcela({ cartaoVinculo: { id: 1, pagamentoIndividualId: 55 } }),
    parcela({ cartaoVinculo: { id: 2, fatura: { paga: true, pagamentoId: 56 } } }),
  ], periodo);
  assert.equal(totais.get(1)?.entradasPendentesMes, 200.2);
});
