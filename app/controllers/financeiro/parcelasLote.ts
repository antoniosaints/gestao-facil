import type { Request, Response } from "express";
import { MetodoPagamento } from "../../../generated";
import type { Prisma } from "../../../generated";
import type { ParcelaIgnorada } from "../../services/financeiro/parcelaFinanceiraPolicy";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { startOfDay } from "../../helpers/financialDate";
import { sendUpdateTable as sendVendasUpdateTable } from "../../hooks/vendas/socket";
import { sendFinanceiroUpdated } from "../../hooks/financeiro/socket";
import { prisma } from "../../utils/prisma";
import { handleError } from "../../utils/handleError";
import { ResponseHandler } from "../../utils/response";
import {
  carregarParcelasDoLote,
  conflitoParcela,
  excluirParcelasDoLote,
  parcelaAtualEditavel,
  separarParcelasEditaveis,
  tentarItemDoLote,
} from "../../services/financeiro/parcelasLoteService";
import {
  MOTIVO_JA_EFETIVADA,
  MOTIVO_NAO_EFETIVADA,
  separarParcelasParaEfetivar,
  separarParcelasParaEstornar,
} from "../../services/financeiro/parcelaFinanceiraPolicy";
import {
  pagarParcelaCartao,
  estornarParcelaCartao,
} from "../../services/financeiro/cartaoParcelaPagamentoService";
import { registrarPagamentoSePendente } from "../../services/financeiro/parcelaPagamentoService";
import { requireContaFinanceiraPadrao } from "../../services/financeiro/contaFinanceiraPadraoService";
import { assertFutureSettlementAllowed } from "../../services/financeiro/financeiroPolicyService";
import { processarPosPagamentoAssinaturaPagar } from "../../services/financeiro/assinaturasPagarService";
import { processarPosPagamentoRecorrencia } from "../../services/financeiro/lancamentoRecorrenciaService";
import { syncVendasStatusByLancamentosFinanceiros } from "../../services/vendas/vendaFinanceiroStatusService";
import { atualizarStatusLancamentos } from "./hooks";

export function parseIdsDoLote(value: unknown) {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0 && id <= 2_147_483_647),
    ),
  ];
}

type ParcelaDoLote = Awaited<ReturnType<typeof carregarParcelasDoLote>>[number];
async function processarItens(
  rows: ParcelaDoLote[],
  ignoradas: ParcelaIgnorada[],
  operation: (
    tx: Prisma.TransactionClient,
    row: ParcelaDoLote,
  ) => Promise<number | void>,
) {
  const aplicar: ParcelaDoLote[] = [];
  let parcelasRecorrentesGeradas = 0;
  for (const [index, row] of rows.entries()) {
    try {
      let criadas = 0;
      const falha = await tentarItemDoLote(prisma, row.id, async (tx) => {
        criadas = Number(await operation(tx, row)) || 0;
      });
      if (falha) ignoradas.push(falha);
      else {
        aplicar.push(row);
        parcelasRecorrentesGeradas += criadas;
      }
    } catch (error) {
      console.error(
        "[parcelas-lote] Lote interrompido por falha técnica",
        error,
      );
      for (const item of rows.slice(index))
        ignoradas.push({
          id: item.id,
          motivo:
            "Não processada: o lote foi interrompido por uma falha técnica. Tente novamente.",
        });
      return { aplicar, parcelasRecorrentesGeradas, interrompido: true };
    }
  }
  return { aplicar, parcelasRecorrentesGeradas, interrompido: false };
}

async function propagar(
  contaId: number,
  lancamentoIds: number[],
  reason: string,
  total: number,
) {
  if (!lancamentoIds.length) return;
  await atualizarStatusLancamentos(contaId);
  const vendas = await syncVendasStatusByLancamentosFinanceiros(
    prisma,
    contaId,
    lancamentoIds,
  );
  if (vendas.length)
    sendVendasUpdateTable(contaId, {
      reason: "financeiro-venda-atualizado",
      vendaIds: vendas,
    });
  sendFinanceiroUpdated(contaId, { reason, total });
}

export async function atualizarIgnoradoMultiplasParcelas(
  req: Request,
  res: Response,
): Promise<any> {
  const { contaId } = getCustomRequest(req).customData;
  const ids = parseIdsDoLote(req.body?.parcelas);
  if (!ids.length || typeof req.body?.ignorado !== "boolean")
    return res
      .status(400)
      .json({
        message: "Informe as parcelas e o estado de ignorado (boolean).",
      });
  const ignorado = req.body.ignorado;
  try {
    const rows = await carregarParcelasDoLote(prisma, ids, contaId);
    const editaveis = separarParcelasEditaveis(rows, ids);
    const ignoradas = [...editaveis.ignoradas];
    const resultado = await processarItens(
      editaveis.aplicar,
      ignoradas,
      async (tx, row) => {
        await parcelaAtualEditavel(tx, contaId, row.id);
        const updated = await tx.parcelaFinanceiro.updateMany({
          where: { id: row.id, lancamento: { contaId } },
          data: { ignorado },
        });
        if (updated.count !== 1)
          throw conflitoParcela("A parcela deixou de estar disponível.");
      },
    );
    await propagar(
      contaId,
      [...new Set(resultado.aplicar.map((row) => row.lancamentoId))],
      "parcelas-ignorado-em-lote",
      resultado.aplicar.length,
    );
    return ResponseHandler(res, "Lote de parcelas processado.", {
      atualizadas: resultado.aplicar.length,
      ignorado,
      ignoradas,
      interrompido: resultado.interrompido,
    });
  } catch (error) {
    handleError(res, error);
  }
}

export async function estornarMultiplasParcelas(
  req: Request,
  res: Response,
): Promise<any> {
  const { contaId } = getCustomRequest(req).customData;
  const ids = parseIdsDoLote(req.body?.parcelas);
  if (!ids.length)
    return res
      .status(400)
      .json({ message: "Informe as parcelas que deseja estornar." });
  try {
    const rows = await carregarParcelasDoLote(prisma, ids, contaId);
    const editaveis = separarParcelasEditaveis(rows, ids, true);
    const elegiveis = separarParcelasParaEstornar(editaveis.aplicar);
    const ignoradas = [...editaveis.ignoradas, ...elegiveis.ignoradas];
    const resultado = await processarItens(
      editaveis.aplicar.filter((row) => elegiveis.aplicar.includes(row.id)),
      ignoradas,
      async (tx, row) => {
        const atual = await parcelaAtualEditavel(tx, contaId, row.id, true);
        if (!atual.pago) throw conflitoParcela(MOTIVO_NAO_EFETIVADA);
        if (await estornarParcelaCartao(tx, contaId, row.id)) return;
        const updated = await tx.parcelaFinanceiro.updateMany({
          where: {
            id: row.id,
            pago: true,
            cartaoVinculo: { is: null },
            lancamento: { contaId },
          },
          data: {
            pago: false,
            formaPagamento: null,
            valorPago: null,
            dataPagamento: null,
            contaFinanceira: null,
          },
        });
        if (updated.count !== 1)
          throw conflitoParcela("A parcela foi alterada por outra operação.");
      },
    );
    await propagar(
      contaId,
      [...new Set(resultado.aplicar.map((row) => row.lancamentoId))],
      "parcelas-estornadas-em-lote",
      resultado.aplicar.length,
    );
    return ResponseHandler(res, "Lote de estorno processado.", {
      estornadas: resultado.aplicar.length,
      ignoradas,
      interrompido: resultado.interrompido,
    });
  } catch (error) {
    handleError(res, error);
  }
}

export async function pagarMultiplasParcelas(
  req: Request,
  res: Response,
): Promise<any> {
  const { contaId } = getCustomRequest(req).customData;
  const ids = parseIdsDoLote(req.body?.parcelas);
  if (!ids.length)
    return res
      .status(400)
      .json({ message: "Informe as parcelas que deseja efetivar." });
  const dataPagamento = startOfDay(req.body?.dataPagamento || new Date());
  const metodoPagamento = req.body?.metodoPagamento || "PIX";
  if (
    Number.isNaN(dataPagamento.getTime()) ||
    !Object.values(MetodoPagamento).includes(metodoPagamento)
  )
    return res
      .status(400)
      .json({ message: "Informe uma data e um método de pagamento válidos." });
  try {
    const rows = await carregarParcelasDoLote(prisma, ids, contaId);
    const editaveis = separarParcelasEditaveis(rows, ids, true);
    const elegiveis = separarParcelasParaEfetivar(editaveis.aplicar);
    const ignoradas = [...editaveis.ignoradas, ...elegiveis.ignoradas];
    const candidatas = editaveis.aplicar.filter((row) =>
      elegiveis.aplicar.includes(row.id),
    );
    if (!candidatas.length)
      return ResponseHandler(res, "Nenhuma parcela elegível para efetivação.", {
        efetivadas: 0,
        ignoradas,
        parcelasRecorrentesGeradas: 0,
      });
    let contaPagamento: number;
    try {
      const contas = [
        ...new Set(
          candidatas
            .map((row) => row.contaFinanceira ?? row.contaFinanceiraLancamento)
            .filter((id): id is number => id !== null),
        ),
      ];
      contaPagamento = await requireContaFinanceiraPadrao(
        prisma,
        contaId,
        req.body?.contaPagamento ??
          (contas.length === 1 ? contas[0] : undefined),
      );
      await assertFutureSettlementAllowed(contaId, [dataPagamento]);
    } catch (error) {
      return res
        .status(400)
        .json({
          message:
            error instanceof Error
              ? error.message
              : "Não foi possível validar a efetivação.",
        });
    }
    const resultado = await processarItens(
      candidatas,
      ignoradas,
      async (tx, row) => {
        const atual = await parcelaAtualEditavel(tx, contaId, row.id, true);
        if (atual.pago) throw conflitoParcela(MOTIVO_JA_EFETIVADA);
        if (
          !(await pagarParcelaCartao(tx, contaId, row.id, {
            valor: atual.valor,
            data: dataPagamento,
            contaPagamento,
            metodoPagamento,
          }))
        ) {
          await registrarPagamentoSePendente(
            tx,
            row.id,
            {
              pago: true,
              valorPago: atual.valor,
              formaPagamento: metodoPagamento,
              dataPagamento,
              contaFinanceira: contaPagamento,
            },
            true,
          );
        }
        await processarPosPagamentoAssinaturaPagar(tx, row.lancamentoId);
        return (await processarPosPagamentoRecorrencia(tx, row.lancamentoId))
          .criadas;
      },
    );
    await propagar(
      contaId,
      [...new Set(resultado.aplicar.map((row) => row.lancamentoId))],
      "parcelas-pagas-em-lote",
      resultado.aplicar.length,
    );
    return ResponseHandler(res, "Lote de efetivação processado.", {
      efetivadas: resultado.aplicar.length,
      ignoradas,
      parcelasRecorrentesGeradas: resultado.parcelasRecorrentesGeradas,
      interrompido: resultado.interrompido,
    });
  } catch (error) {
    handleError(res, error);
  }
}

export async function deletarMultiplasParcelas(
  req: Request,
  res: Response,
): Promise<any> {
  const { contaId } = getCustomRequest(req).customData;
  const ids = parseIdsDoLote(req.body?.parcelas);
  if (!ids.length)
    return res
      .status(400)
      .json({ message: "Informe as parcelas que deseja excluir." });
  try {
    const resultado = await prisma.$transaction(
      (tx) => excluirParcelasDoLote(tx, contaId, ids),
      { isolationLevel: "ReadCommitted", timeout: 30000 },
    );
    await propagar(
      contaId,
      resultado.lancamentoIds,
      "parcelas-excluidas-em-lote",
      resultado.aplicar.length,
    );
    return ResponseHandler(res, "Lote de exclusão processado.", {
      excluidas: resultado.aplicar.length,
      ignoradas: resultado.ignoradas,
    });
  } catch (error) {
    handleError(res, error);
  }
}
