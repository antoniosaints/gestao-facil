import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  conferirSelecao,
  filtroPeriodo,
  gerarCobrancaClienteSchema,
  periodoCobrancaSchema,
  selecaoCobrancaSchema,
} from "./clienteCobrancaPolicy";

test("período usa os limites inclusivos de Brasília", () => {
  const range = filtroPeriodo(
    periodoCobrancaSchema.parse({ inicio: "2026-12-01", fim: "2026-12-31" }),
  );
  assert.equal(range.gte.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(range.lte.toISOString(), "2027-01-01T02:59:59.999Z");
});
test("rejeita datas inexistentes, formato incorreto e período invertido", () => {
  for (const input of [
    { inicio: "2026-02-30", fim: "2026-03-01" },
    { inicio: "01/12/2026", fim: "2026-12-31" },
    { inicio: "2026-12-31", fim: "2026-12-01" },
  ])
    assert.equal(periodoCobrancaSchema.safeParse(input).success, false);
});
test("seleção é explícita, única, limitada e ordenada", () => {
  const base = { inicio: "2026-12-01", fim: "2026-12-31" };
  assert.deepEqual(
    selecaoCobrancaSchema.parse({ ...base, parcelaIds: [3, 1, 3] }).parcelaIds,
    [1, 3],
  );
  for (const parcelaIds of [
    [],
    [0],
    ["1"],
    Array.from({ length: 501 }, (_, i) => i + 1),
  ])
    assert.equal(
      selecaoCobrancaSchema.safeParse({ ...base, parcelaIds }).success,
      false,
    );
  assert.equal(
    gerarCobrancaClienteSchema.safeParse({
      ...base,
      parcelaIds: [1],
      chave: "invalid",
    }).success,
    false,
  );
});
test("total é calculado no servidor em centavos; seleção parcial ou inválida não é cobrada", () => {
  assert.equal(
    conferirSelecao(
      [
        { id: 1, valor: "0.10" },
        { id: 2, valor: "0.20" },
      ],
      [1, 2],
    ),
    0.3,
  );
  assert.throws(() => conferirSelecao([{ id: 1, valor: 100 }], [1, 2]));
  assert.throws(() => conferirSelecao([{ id: 3, valor: 100 }], [1]));
  assert.throws(() => conferirSelecao([{ id: 1, valor: 0 }], [1]));
});
