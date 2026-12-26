import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../app/utils/prisma";
import {
  excluirParcelasDoLote,
  MOTIVO_PARCELA_INDISPONIVEL,
} from "../app/services/financeiro/parcelasLoteService";

async function main() {
  assert.equal(
    process.env.FINANCEIRO_QA_LOTE,
    "1",
    "Opt-in: FINANCEIRO_QA_LOTE=1",
  );
  const rollback = new Error("ROLLBACK_QA_LOTE");
  const tag = `parcelas-lote-${randomUUID()}`;
  const contaIds: number[] = [];
  let assertions = 0;
  try {
    await prisma.$transaction(
      async (tx) => {
        async function tenant(suffix: string) {
          const conta = await tx.contas.create({
            data: {
              nome: `${tag}-${suffix}`,
              email: `${tag}-${suffix}@example.invalid`,
              asaasCustomerId: `${tag}-${suffix}`,
              status: "INATIVO",
              valor: 0,
              data: new Date(),
            },
          });
          contaIds.push(conta.id);
          const categoria = await tx.categoriaFinanceiro.create({
            data: { contaId: conta.id, nome: "QA lote" },
          });
          return { conta, categoria };
        }
        const own = await tenant("own");
        const other = await tenant("other");
        async function create(
          name: string,
          paid: boolean[],
          target = own,
          origemSistema: "MANUAL" | "EMPRESTIMO" = "MANUAL",
        ) {
          return tx.lancamentoFinanceiro.create({
            data: {
              contaId: target.conta.id,
              categoriaId: target.categoria.id,
              descricao: name,
              tipo: "RECEITA",
              formaPagamento: "PIX",
              status: "PENDENTE",
              dataLancamento: new Date("2026-12-01T03:00:00Z"),
              origemSistema,
              parcelas: {
                create: paid.map((pago, i) => ({
                  numero: i + 1,
                  valor: 50,
                  pago,
                  vencimento: new Date("2026-12-10T03:00:00Z"),
                })),
              },
            },
            include: { parcelas: { orderBy: { numero: "asc" } } },
          });
        }
        const solo = await create("Única", [false]);
        const triple = await create("Três", [false, false, false]);
        const mixed = await create("Parcial", [true, false]);
        const charged = await create("Com cobrança", [false, false]);
        const protectedRow = await create(
          "Empréstimo",
          [false, false],
          own,
          "EMPRESTIMO",
        );
        const foreign = await create("Outra conta", [false, false], other);
        await tx.cobrancasFinanceiras.create({
          data: {
            contaId: own.conta.id,
            lancamentoId: charged.parcelas[0].id,
            valor: 50,
            gateway: "qa-isolada",
            dataVencimento: new Date("2026-12-10T03:00:00Z"),
          },
        });
        const ids = [
          solo.parcelas[0].id,
          ...triple.parcelas.map((p) => p.id),
          ...mixed.parcelas.map((p) => p.id),
          charged.parcelas[0].id,
          protectedRow.parcelas[0].id,
          foreign.parcelas[0].id,
        ];
        const result = await excluirParcelasDoLote(tx, own.conta.id, ids);
        assert.equal(result.aplicar.length, 3);
        assert.equal(result.ignoradas.length, 6);
        assert.ok(
          result.ignoradas.some(
            (row) =>
              row.id === solo.parcelas[0].id &&
              row.motivo.includes("ao menos uma"),
          ),
        );
        assert.ok(
          result.ignoradas.some(
            (row) =>
              row.id === foreign.parcelas[0].id &&
              row.motivo === MOTIVO_PARCELA_INDISPONIVEL,
          ),
        );
        assert.ok(
          result.ignoradas.some(
            (row) =>
              row.id === charged.parcelas[0].id &&
              row.motivo.includes("cobrança"),
          ),
        );
        assert.ok(
          result.ignoradas.some(
            (row) =>
              row.id === protectedRow.parcelas[0].id &&
              row.motivo.includes("empréstimo"),
          ),
        );
        assertions += 6;
        for (const [parent, count] of [
          [solo, 1],
          [triple, 1],
          [mixed, 1],
          [charged, 2],
          [protectedRow, 2],
          [foreign, 2],
        ] as const) {
          assert.equal(
            await tx.parcelaFinanceiro.count({
              where: { lancamentoId: parent.id },
            }),
            count,
          );
          assertions++;
        }
        assert.ok(
          await tx.parcelaFinanceiro.findUnique({
            where: { id: triple.parcelas[0].id },
          }),
        );
        assertions++;
        throw rollback;
      },
      { timeout: 60000 },
    );
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    if (contaIds.length)
      assert.equal(
        await prisma.contas.count({ where: { id: { in: contaIds } } }),
        0,
        "Rollback deve remover todos os dados sintéticos",
      );
    await prisma.$disconnect();
  }
  console.log(
    JSON.stringify({ assertions, syntheticOnly: true, rollbackComplete: true }),
  );
}
main().then(
  () => process.exit(0),
  (error) => {
    console.error(error.message);
    process.exit(1);
  },
);
