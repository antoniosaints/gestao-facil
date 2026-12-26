import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../app/utils/prisma";
import { deleteOperationalCharge } from "../app/services/financeiro/deleteOperationalCharge";

async function main() {
  assert.equal(
    process.env.FINANCEIRO_QA_EXCLUSAO_COBRANCA,
    "1",
    "Opt-in: FINANCEIRO_QA_EXCLUSAO_COBRANCA=1",
  );
  const rollback = new Error("ROLLBACK_QA_EXCLUSAO_COBRANCA");
  const tag = `charge-delete-${randomUUID()}`;
  const tenantIds: number[] = [];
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
          tenantIds.push(conta.id);
          const user = await tx.usuarios.create({
            data: {
              contaId: conta.id,
              nome: "QA inativo",
              email: `${tag}-${suffix}-user@example.invalid`,
              senha: randomUUID(),
              permissao: "admin",
              status: "INATIVO",
            },
          });
          const categoria = await tx.categoriaFinanceiro.create({
            data: { contaId: conta.id, nome: "QA exclusão" },
          });
          return { conta, user, categoria };
        }
        const own = await tenant("own"),
          other = await tenant("other");
        let counter = 0;
        async function create(
          status: "CANCELADO" | "ESTORNADO" | "PENDENTE" | "EFETIVADO",
          liquidada = false,
        ) {
          const parent = await tx.lancamentoFinanceiro.create({
            data: {
              contaId: own.conta.id,
              categoriaId: own.categoria.id,
              descricao: "Parcela preservada",
              tipo: "RECEITA",
              formaPagamento: "PIX",
              status: liquidada ? "PAGO" : "PENDENTE",
              dataLancamento: new Date("2026-12-01T03:00:00Z"),
              parcelas: {
                create: {
                  numero: 1,
                  valor: 50,
                  pago: liquidada,
                  vencimento: new Date("2026-12-10T03:00:00Z"),
                },
              },
            },
            include: { parcelas: true },
          });
          const id = ++counter;
          const charge = await tx.cobrancasFinanceiras.create({
            data: {
              contaId: own.conta.id,
              idCobranca:
                status === "PENDENTE"
                  ? `CCP_${tag}-${id}`
                  : String(900000000000 + id),
              Uid: `CCP_${tag}-${id}`,
              gateway: "mercadopago",
              status,
              valor: 50,
              dataVencimento: new Date("2026-12-10T03:00:00Z"),
              observacao: "QA cobrança operacional",
              lancamentoId: parent.parcelas[0].id,
            },
          });
          await tx.cobrancaClienteParcela.create({
            data: {
              cobrancaId: charge.id,
              parcelaId: parent.parcelas[0].id,
              valor: 50,
              liquidadaEm: liquidada ? new Date("2026-12-10T15:00:00Z") : null,
            },
          });
          await tx.cobrancaClienteSelecao.create({
            data: {
              chave: `${tag}-${id}`,
              dados: {},
              contaId: own.conta.id,
              cobrancaId: charge.id,
            },
          });
          return { charge, parent };
        }
        const db = { $transaction: async (operation: any) => operation(tx) };
        for (const status of ["CANCELADO", "ESTORNADO", "PENDENTE"] as const) {
          const data = await create(status);
          await assert.rejects(
            tx.cobrancasFinanceiras.delete({ where: { id: data.charge.id } }),
            { code: "P2003" },
          );
          assertions++;
          await deleteOperationalCharge(
            db,
            own.conta.id,
            own.user.id,
            data.charge.id,
          );
          assert.equal(
            await tx.cobrancasFinanceiras.count({
              where: { id: data.charge.id },
            }),
            0,
          );
          assertions++;
          assert.equal(
            await tx.cobrancaClienteParcela.count({
              where: { cobrancaId: data.charge.id },
            }),
            0,
          );
          assertions++;
          assert.equal(
            await tx.cobrancaClienteSelecao.count({
              where: { cobrancaId: data.charge.id },
            }),
            0,
          );
          assertions++;
          assert.deepEqual(
            await tx.parcelaFinanceiro.findMany({
              where: { lancamentoId: data.parent.id },
            }),
            data.parent.parcelas,
          );
          assertions++;
          assert.equal(
            await tx.lancamentoFinanceiro.count({
              where: { id: data.parent.id },
            }),
            1,
          );
          assertions++;
        }
        const liquidada = await create("CANCELADO", true);
        await assert.rejects(
          deleteOperationalCharge(
            db,
            own.conta.id,
            own.user.id,
            liquidada.charge.id,
          ),
          { status: 409, code: "charge_already_settled" },
        );
        assertions++;
        assert.equal(
          await tx.cobrancaClienteParcela.count({
            where: { cobrancaId: liquidada.charge.id },
          }),
          1,
        );
        assertions++;
        const paga = await create("EFETIVADO", true);
        await assert.rejects(
          deleteOperationalCharge(
            db,
            own.conta.id,
            own.user.id,
            paga.charge.id,
          ),
          { status: 409 },
        );
        assertions++;
        const foreign = await create("CANCELADO");
        await assert.rejects(
          deleteOperationalCharge(
            db,
            other.conta.id,
            other.user.id,
            foreign.charge.id,
          ),
          { status: 404 },
        );
        assertions++;
        assert.equal(
          await tx.cobrancaClienteSelecao.count({
            where: { cobrancaId: foreign.charge.id },
          }),
          1,
        );
        assertions++;
        throw rollback;
      },
      { timeout: 60000 },
    );
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    if (tenantIds.length)
      assert.equal(
        await prisma.contas.count({ where: { id: { in: tenantIds } } }),
        0,
        "Rollback deve remover todos os dados sintéticos",
      );
    await prisma.$disconnect();
  }
  console.log(
    JSON.stringify({ assertions, syntheticOnly: true, rollbackComplete: true }),
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
