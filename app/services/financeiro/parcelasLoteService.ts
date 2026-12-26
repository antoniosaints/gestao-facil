import { Prisma, type PrismaClient } from "../../../generated";
import { motivoMovimentacaoProtegida } from "./lancamentoEmprestimoPolicy";
import {
  separarParcelasParaExcluir,
  type ParcelaIgnorada,
} from "./parcelaFinanceiraPolicy";
import { sincronizarCursorRecorrencia } from "./lancamentoRecorrenciaService";

export const MOTIVO_PARCELA_INDISPONIVEL =
  "Parcela não encontrada ou indisponível nesta conta.";
export function conflitoParcela(message: string) {
  return Object.assign(new Error(message), {
    status: 409,
    code: "parcela_lote_conflito",
  });
}

export async function carregarParcelasDoLote(
  db: Prisma.TransactionClient,
  ids: number[],
  contaId: number,
) {
  const rows = await db.parcelaFinanceiro.findMany({
    where: { id: { in: ids }, lancamento: { contaId } },
    select: {
      id: true,
      numero: true,
      pago: true,
      valor: true,
      contaFinanceira: true,
      lancamentoId: true,
      cartaoVinculo: { select: { fatura: { select: { cartaoId: true } } } },
      lancamento: {
        select: {
          contasFinanceiroId: true,
          origemSistema: true,
          parcelas: {
            where: { cartaoVinculo: { isNot: null } },
            select: { id: true },
            take: 1,
          },
        },
      },
      CobrancasFinanceiras: { select: { id: true }, take: 1 },
      cobrancasCliente: { select: { cobrancaId: true }, take: 1 },
    },
  });
  return rows
    .sort(
      (a, b) =>
        (a.cartaoVinculo?.fatura.cartaoId ?? 0) -
          (b.cartaoVinculo?.fatura.cartaoId ?? 0) || a.id - b.id,
    )
    .map((row) => ({
      id: row.id,
      numero: row.numero,
      pago: row.pago,
      valor: row.valor,
      contaFinanceira: row.contaFinanceira,
      lancamentoId: row.lancamentoId,
      contaFinanceiraLancamento: row.lancamento.contasFinanceiroId,
      cartaoId: row.cartaoVinculo?.fatura.cartaoId ?? null,
      temCobranca:
        row.CobrancasFinanceiras.length > 0 || row.cobrancasCliente.length > 0,
      origemSistema: row.lancamento.origemSistema,
      lancamentoTemCartao: row.lancamento.parcelas.length > 0,
    }));
}
type ParcelaDoLote = Awaited<ReturnType<typeof carregarParcelasDoLote>>[number];

export function separarParcelasEditaveis(
  parcelas: ParcelaDoLote[],
  ids: number[],
  permitirVinculoCartao = false,
) {
  const aplicar: ParcelaDoLote[] = [];
  const ignoradas: ParcelaIgnorada[] = [];
  const encontradas = new Set(parcelas.map((row) => row.id));
  for (const id of ids)
    if (!encontradas.has(id))
      ignoradas.push({ id, motivo: MOTIVO_PARCELA_INDISPONIVEL });
  for (const row of parcelas) {
    const motivo = motivoMovimentacaoProtegida(
      row.origemSistema,
      row.lancamentoTemCartao,
      permitirVinculoCartao,
    );
    if (motivo) ignoradas.push({ id: row.id, motivo });
    else aplicar.push(row);
  }
  return { aplicar, ignoradas };
}

/** Cada item tem rollback próprio; falhas técnicas são propagadas ao orquestrador. */
export async function tentarItemDoLote(
  db: Pick<PrismaClient, "$transaction">,
  id: number,
  operation: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<ParcelaIgnorada | null> {
  try {
    await db.$transaction(operation, {
      isolationLevel: "ReadCommitted",
      timeout: 30000,
    });
    return null;
  } catch (error) {
    let motivo: string;
    if (
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number" &&
      error.status >= 400 &&
      error.status < 500
    )
      motivo = error.message;
    else if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ["P2003", "P2025"].includes(error.code)
    )
      motivo =
        "A parcela possui vínculos impeditivos ou deixou de estar disponível.";
    else throw error;
    return { id, motivo };
  }
}

export async function parcelaAtualEditavel(
  db: Prisma.TransactionClient,
  contaId: number,
  id: number,
  permitirVinculoCartao = false,
) {
  const rows = await carregarParcelasDoLote(db, [id], contaId);
  const { aplicar, ignoradas } = separarParcelasEditaveis(
    rows,
    [id],
    permitirVinculoCartao,
  );
  if (!aplicar.length) throw conflitoParcela(ignoradas[0].motivo);
  return aplicar[0];
}

/** Chamado dentro de uma transação, também pela exclusão individual. */
export async function excluirParcelasDoLote(
  db: Prisma.TransactionClient,
  contaId: number,
  ids: number[],
) {
  const parents = await db.lancamentoFinanceiro.findMany({
    where: { contaId, parcelas: { some: { id: { in: ids } } } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  for (const parent of parents) {
    await db.$queryRaw(
      Prisma.sql`SELECT id FROM LancamentoFinanceiro WHERE id = ${parent.id} AND contaId = ${contaId} FOR UPDATE`,
    );
    await db.$queryRaw(
      Prisma.sql`SELECT id FROM ParcelaFinanceiro WHERE lancamentoId = ${parent.id} ORDER BY id FOR UPDATE`,
    );
  }
  const rows = await carregarParcelasDoLote(db, ids, contaId);
  const editaveis = separarParcelasEditaveis(rows, ids);
  const counts = await db.parcelaFinanceiro.groupBy({
    by: ["lancamentoId"],
    where: {
      lancamentoId: { in: parents.map((row) => row.id) },
      lancamento: { contaId },
    },
    _count: { _all: true },
  });
  const elegiveis = separarParcelasParaExcluir(
    editaveis.aplicar,
    Object.fromEntries(
      counts.map((row) => [row.lancamentoId, row._count._all]),
    ),
  );
  const ignoradas = [...editaveis.ignoradas, ...elegiveis.ignoradas];
  const aplicar: number[] = [];
  if (elegiveis.aplicar.length) {
    const deleted = await db.parcelaFinanceiro.deleteMany({
      where: {
        id: { in: elegiveis.aplicar },
        pago: false,
        CobrancasFinanceiras: { none: {} },
        cobrancasCliente: { none: {} },
        lancamento: { contaId },
      },
    });
    if (deleted.count !== elegiveis.aplicar.length)
      throw conflitoParcela(
        "As parcelas foram alteradas por outra operação. Recarregue os dados.",
      );
    aplicar.push(...elegiveis.aplicar);
  }
  const lancamentoIds = [
    ...new Set(
      rows
        .filter((row) => aplicar.includes(row.id))
        .map((row) => row.lancamentoId),
    ),
  ];
  for (const id of lancamentoIds) await sincronizarCursorRecorrencia(db, id);
  return { aplicar, ignoradas, lancamentoIds };
}
