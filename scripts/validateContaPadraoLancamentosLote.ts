import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "../generated";
import { prisma } from "../app/utils/prisma";
import { alterarContaPadraoLancamentosLote } from "../app/services/financeiro/contaPadraoLancamentosLoteService";
import { requireContaFinanceiraPadrao } from "../app/services/financeiro/contaFinanceiraPadraoService";

async function main() {
  assert.equal(
    process.env.FINANCEIRO_QA_CONTA_PADRAO,
    "1",
    "Opt-in: FINANCEIRO_QA_CONTA_PADRAO=1",
  );
  const rollback = new Error("ROLLBACK_QA_CONTA_PADRAO");
  const tag = `conta-padrao-${randomUUID()}`;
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
          const categoria = await tx.categoriaFinanceiro.create({
            data: { contaId: conta.id, nome: "QA conta padrão" },
          });
          const banco = await tx.contasFinanceiro.create({
            data: { contaId: conta.id, nome: "Origem" },
          });
          return { conta, categoria, banco };
        }
        const own = await tenant("own"),
          other = await tenant("other");
        const destino = await tx.contasFinanceiro.create({
          data: { contaId: own.conta.id, nome: "Novo padrão" },
        });
        const tecnica = await tx.contasFinanceiro.create({
          data: {
            contaId: own.conta.id,
            nome: "Técnica",
            finalidade: "CARTAO",
          },
        });
        async function create(target = own, legado = false, protegido = false) {
          return tx.lancamentoFinanceiro.create({
            data: {
              contaId: target.conta.id,
              categoriaId: target.categoria.id,
              contasFinanceiroId: target.banco.id,
              descricao: "QA conta padrão",
              tipo: "RECEITA",
              formaPagamento: "PIX",
              status: "PARCIAL",
              dataLancamento: new Date("2026-12-01T03:00:00Z"),
              origemSistema: protegido ? "EMPRESTIMO" : "MANUAL",
              parcelas: {
                create: [true, false].map((pago, i) => ({
                  numero: i + 1,
                  valor: 50,
                  pago,
                  contaFinanceira: legado && pago ? null : target.banco.id,
                  vencimento: new Date("2026-12-10T03:00:00Z"),
                })),
              },
            },
            include: { parcelas: { orderBy: { id: "asc" } } },
          });
        }
        const data = await create(),
          foreign = await create(other),
          legado = await create(own, true),
          protegido = await create(own, false, true),
          untouched = await create();
        const db = {
          $transaction: async (operation: any) => operation(tx),
        } as unknown as PrismaClient;
        assert.deepEqual(
          await alterarContaPadraoLancamentosLote(
            db,
            own.conta.id,
            [data.id],
            destino.id,
          ),
          { count: 1 },
        );
        assertions++;
        const updated = await tx.lancamentoFinanceiro.findUniqueOrThrow({
          where: { id: data.id },
          include: { parcelas: { orderBy: { id: "asc" } } },
        });
        assert.equal(updated.contasFinanceiroId, destino.id);
        assertions++;
        assert.deepEqual(
          updated.parcelas,
          data.parcelas,
          "Nenhum campo das parcelas, pagas ou pendentes, pode mudar",
        );
        assertions++;
        assert.equal(updated.parcelas[0].contaFinanceira, own.banco.id);
        assertions++;
        assert.equal(
          await requireContaFinanceiraPadrao(
            tx,
            own.conta.id,
            updated.contasFinanceiroId ?? updated.parcelas[1].contaFinanceira,
          ),
          destino.id,
        );
        assertions++;
        for (const target of [other.banco.id, tecnica.id]) {
          await assert.rejects(
            alterarContaPadraoLancamentosLote(
              db,
              own.conta.id,
              [untouched.id],
              target,
            ),
            { status: 400 },
          );
          assertions++;
        }
        await assert.rejects(
          alterarContaPadraoLancamentosLote(
            db,
            own.conta.id,
            [untouched.id, foreign.id],
            destino.id,
          ),
          { code: "lancamentos_indisponiveis" },
        );
        assertions++;
        await assert.rejects(
          alterarContaPadraoLancamentosLote(
            db,
            own.conta.id,
            [legado.id],
            destino.id,
          ),
          { code: "quitacao_sem_conta_propria" },
        );
        assertions++;
        await assert.rejects(
          alterarContaPadraoLancamentosLote(
            db,
            own.conta.id,
            [protegido.id],
            destino.id,
          ),
          { code: "lancamento_protegido" },
        );
        assertions++;
        assert.equal(
          (
            await tx.lancamentoFinanceiro.findUniqueOrThrow({
              where: { id: untouched.id },
            })
          ).contasFinanceiroId,
          own.banco.id,
        );
        assertions++;
        assert.equal(
          (
            await tx.lancamentoFinanceiro.findUniqueOrThrow({
              where: { id: foreign.id },
            })
          ).contasFinanceiroId,
          other.banco.id,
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
