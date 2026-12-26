import { Prisma, type PrismaClient } from "../../../generated";
import { AppRequirementError } from "../../utils/appRequirementError";
import { motivoMovimentacaoProtegida } from "./lancamentoEmprestimoPolicy";

export function parseContaPadraoLote(value: unknown): number {
  const id =
    typeof value === "number" ||
    (typeof value === "string" && /^\d+$/.test(value))
      ? Number(value)
      : NaN;
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647)
    throw new AppRequirementError(
      "Selecione uma conta financeira válida.",
      "conta_padrao_invalida",
      400,
    );
  return id;
}

/** Altera apenas o padrão do lançamento; não grava nenhum campo das parcelas. */
export async function alterarContaPadraoLancamentosLote(
  db: PrismaClient,
  contaId: number,
  ids: number[],
  destino: number,
  extras: { categoriaId?: number; clienteId?: number | null } = {},
) {
  const contaDestinoId = parseContaPadraoLote(destino);
  const selecionados = [...new Set(ids)].sort((a, b) => a - b);
  if (
    !selecionados.length ||
    selecionados.length > 500 ||
    selecionados.some(
      (id) => !Number.isInteger(id) || id <= 0 || id > 2_147_483_647,
    )
  )
    throw new AppRequirementError(
      "Selecione entre 1 e 500 lançamentos válidos.",
      "lancamentos_invalidos",
      400,
    );
  return db.$transaction(
    async (tx) => {
      const conta = await tx.contasFinanceiro.findFirst({
        where: { id: contaDestinoId, contaId, finalidade: "OPERACIONAL" },
        select: { id: true },
      });
      if (!conta)
        throw new AppRequirementError(
          "Conta financeira inválida para esta conta.",
          "conta_padrao_invalida",
          400,
        );
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM LancamentoFinanceiro WHERE contaId = ${contaId} AND id IN (${Prisma.join(selecionados)}) ORDER BY id FOR UPDATE`,
      );
      await tx.$queryRaw(
        Prisma.sql`SELECT p.id FROM ParcelaFinanceiro p INNER JOIN LancamentoFinanceiro l ON l.id = p.lancamentoId WHERE l.contaId = ${contaId} AND l.id IN (${Prisma.join(selecionados)}) ORDER BY p.lancamentoId, p.id FOR UPDATE`,
      );
      const lancamentos = await tx.lancamentoFinanceiro.findMany({
        where: { contaId, id: { in: selecionados } },
        select: {
          id: true,
          origemSistema: true,
          contasFinanceiroId: true,
          parcelas: {
            where: { cartaoVinculo: { isNot: null } },
            select: { id: true },
            take: 1,
          },
          _count: {
            select: {
              parcelas: { where: { pago: true, contaFinanceira: null } },
            },
          },
        },
      });
      if (lancamentos.length !== selecionados.length)
        throw new AppRequirementError(
          "Alguns lançamentos não estão disponíveis. Recarregue a seleção.",
          "lancamentos_indisponiveis",
          409,
        );
      for (const lancamento of lancamentos) {
        const motivo = motivoMovimentacaoProtegida(
          lancamento.origemSistema,
          lancamento.parcelas.length > 0,
        );
        if (motivo)
          throw new AppRequirementError(motivo, "lancamento_protegido", 409);
        // Uma quitação legada sem conta própria herda o cabeçalho nos cálculos.
        if (
          lancamento.contasFinanceiroId !== contaDestinoId &&
          lancamento._count.parcelas > 0
        )
          throw new AppRequirementError(
            "Há parcelas quitadas antigas sem conta financeira própria. Regularize essas quitações antes de alterar a conta padrão.",
            "quitacao_sem_conta_propria",
            409,
          );
      }
      await tx.lancamentoFinanceiro.updateMany({
        where: { contaId, id: { in: selecionados } },
        data: { ...extras, contasFinanceiroId: contaDestinoId },
      });
      return { count: lancamentos.length };
    },
    { isolationLevel: "ReadCommitted", timeout: 30000 },
  );
}
