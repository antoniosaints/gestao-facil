import type { Prisma } from "../../../generated/client";
import { AppRequirementError } from "../../utils/appRequirementError";

type Db = Pick<Prisma.TransactionClient, "parametrosConta" | "contasFinanceiro" | "categoriaFinanceiro">;
export async function resolverFinanceiroFaturamentoOs(db: Db, contaId: number, input: {
  conta?: number | null; categoria?: number | null; lancamentoManual: boolean;
}) {
  const parametros = await db.parametrosConta.findUnique({
    where: { contaId }, select: { osLancamentoAutomatico: true, osCategoriaFinanceiraId: true, osContaFinanceiraId: true },
  });
  const automatico = Boolean(parametros?.osLancamentoAutomatico);
  if (!automatico && input.lancamentoManual) return null;

  const categoriaId = input.categoria ?? parametros?.osCategoriaFinanceiraId;
  const contaFinanceiraId = input.conta ?? parametros?.osContaFinanceiraId;
  if (!categoriaId || !contaFinanceiraId) {
    throw new AppRequirementError(
      automatico
        ? "Defina a conta e a categoria padrão das OS em Configurações > Financeiro antes de faturar."
        : "Selecione a conta e a categoria para gerar o lançamento financeiro da OS.",
      "os_financeiro_configuracao", 422,
    );
  }
  const [conta, categoria] = await Promise.all([
    db.contasFinanceiro.findFirst({ where: { id: contaFinanceiraId, contaId, finalidade: "OPERACIONAL" }, select: { id: true } }),
    db.categoriaFinanceiro.findFirst({ where: { id: categoriaId, contaId }, select: { id: true } }),
  ]);
  if (!conta || !categoria) throw new AppRequirementError("A conta operacional ou a categoria da OS não está disponível nesta conta. Confira os dados de faturamento e os padrões em Configurações > Financeiro.", "os_financeiro_referencia_invalida", 422);
  return { contaFinanceiraId: conta.id, categoriaId: categoria.id };
}
