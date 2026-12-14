import Decimal from "decimal.js";
import type { PrismaClient } from "../../../generated/client";
import { ApiError } from "./policy";
import { apiEstornoSchema, apiParcelaEfetivarSchema } from "./schemas";
import { executarOperacaoApi } from "./idempotencia";
import { lancamentoSelect, serializeLancamento } from "./financeiro";
import { startOfDay } from "../../helpers/financialDate";
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import { requireContaFinanceiraPadrao } from "../financeiro/contaFinanceiraPadraoService";
import { assertFutureSettlementAllowed } from "../financeiro/financeiroPolicyService";
import { registrarPagamentoSePendente } from "../financeiro/parcelaPagamentoService";
import { pagarParcelaCartao, estornarParcelaCartao } from "../financeiro/cartaoParcelaPagamentoService";
import { processarPosPagamentoAssinaturaPagar } from "../financeiro/assinaturasPagarService";
import { processarPosPagamentoRecorrencia } from "../financeiro/lancamentoRecorrenciaService";
import { resolveLancamentoStatusFromParcelas } from "../financeiro/parcelaFinanceiraPolicy";
import { syncVendasStatusByLancamentosFinanceiros } from "../vendas/vendaFinanceiroStatusService";

export const parcelaSelect = {
  id: true, Uid: true, numero: true, lancamentoId: true, descricao: true,
  valor: true, vencimento: true, pago: true, ignorado: true, valorPago: true,
  dataPagamento: true, formaPagamento: true, contaFinanceira: true,
  cartaoVinculo: { select: { faturaId: true } },
} as const;
export function serializeParcela(row: Record<string, any>) {
  return { ...row, valor: Number(row.valor), valorPago: row.valorPago == null ? null : Number(row.valorPago) };
}

export async function movimentarParcelaApi(db: PrismaClient, ctx: { contaId: number; tokenId: string }, id: number, acao: "efetivar" | "estornar", body: unknown, chave: string) {
  const input = acao === "efetivar" ? apiParcelaEfetivarSchema.parse(body) : apiEstornoSchema.parse(body ?? {});
  return executarOperacaoApi(db, ctx.tokenId, chave, `parcela:${id}:${acao}`, input, async tx => {
    const where = { id, lancamento: { contaId: ctx.contaId } };
    const load = () => tx.parcelaFinanceiro.findFirst({ where, include: { lancamento: true, cartaoVinculo: true, CobrancasFinanceiras: { select: { status: true } } } });
    let parcela = await load();
    if (!parcela) throw new ApiError(404, "installment_not_found", "Parcela não encontrada nesta conta.");
    // Parcelas comuns compartilham o bloqueio do lançamento para numerar saldos
    // parciais e recalcular o status. As de cartão usam o bloqueio do cartão.
    if (!parcela.cartaoVinculo) {
      await tx.$queryRaw`SELECT id FROM LancamentoFinanceiro WHERE id = ${parcela.lancamentoId} AND contaId = ${ctx.contaId} FOR UPDATE`;
      parcela = await load();
      if (!parcela) throw new ApiError(404, "installment_not_found", "Parcela não encontrada nesta conta.");
    }
    if (["EMPRESTIMO", "CAIXINHA", "CARTAO"].includes(parcela.lancamento.origemSistema)) throw new ApiError(409, "managed_installment", "Movimentação gerenciada por empréstimos, caixinhas ou pagamentos técnicos de cartão. Use o módulo responsável.");
    if (parcela.ignorado || parcela.lancamento.ignorado) throw new ApiError(409, "ignored_installment", "Reative o lançamento e a parcela antes de movimentar.");
    if (parcela.CobrancasFinanceiras.some(c => ["PENDENTE", "EFETIVADO"].includes(c.status))) throw new ApiError(409, "installment_has_charge", "Regularize a cobrança vinculada antes de movimentar a parcela pela API.");

    if (acao === "efetivar") {
      const pagamento = apiParcelaEfetivarSchema.parse(input);
      if (parcela.pago) throw new ApiError(409, "installment_already_paid", "A parcela já está efetivada. Para repetir a requisição, use a mesma Idempotency-Key.");
      const valor = new Decimal(pagamento.valorRecebido ?? parcela.valor);
      if (valor.gt(parcela.valor)) throw new ApiError(422, "payment_above_balance", "O valor recebido não pode exceder o valor da parcela.");
      const restante = new Decimal(parcela.valor).minus(valor);
      if (restante.gt(0) && !parcela.cartaoVinculo && !pagamento.novoVencimento) throw new ApiError(422, "remaining_due_date_required", "Informe novoVencimento para o saldo restante do pagamento parcial.");
      let contaPagamento: number;
      try {
        contaPagamento = await requireContaFinanceiraPadrao(tx, ctx.contaId, pagamento.contaFinanceiraId ?? parcela.contaFinanceira ?? parcela.lancamento.contasFinanceiroId);
        await assertFutureSettlementAllowed(ctx.contaId, [pagamento.dataPagamento], tx);
      } catch (error) { throw new ApiError(422, "invalid_settlement", (error as Error).message); }
      const cartao = await pagarParcelaCartao(tx, ctx.contaId, id, { valor, data: startOfDay(pagamento.dataPagamento), contaPagamento, metodoPagamento: pagamento.metodoPagamento });
      if (!cartao) {
        await registrarPagamentoSePendente(tx, id, { pago: true, valorPago: valor, valor, formaPagamento: pagamento.metodoPagamento, dataPagamento: startOfDay(pagamento.dataPagamento), contaFinanceira: contaPagamento }, true);
        if (restante.gt(0)) {
          const ultima = await tx.parcelaFinanceiro.findFirst({ where: { lancamentoId: parcela.lancamentoId }, orderBy: [{ numero: "desc" }, { id: "desc" }], select: { numero: true } });
          await tx.parcelaFinanceiro.create({ data: { Uid: gerarIdUnicoComMetaFinal("PAR"), lancamentoId: parcela.lancamentoId, numero: (ultima?.numero ?? 0) + 1, valor: restante, vencimento: startOfDay(pagamento.novoVencimento!), descricao: `Saldo parcial da parcela ${parcela.numero}`, contaFinanceira: contaPagamento } });
        }
      }
      await processarPosPagamentoAssinaturaPagar(tx, parcela.lancamentoId);
      await processarPosPagamentoRecorrencia(tx, parcela.lancamentoId);
    } else {
      if (!parcela.pago) throw new ApiError(409, "installment_not_paid", "A parcela não está efetivada.");
      const cartao = await estornarParcelaCartao(tx, ctx.contaId, id);
      if (!cartao) {
        const updated = await tx.parcelaFinanceiro.updateMany({ where: { ...where, pago: true, cartaoVinculo: { is: null } }, data: { pago: false, valorPago: null, formaPagamento: null, dataPagamento: null, contaFinanceira: null } });
        if (updated.count !== 1) throw new ApiError(409, "payment_conflict", "A parcela foi alterada em outra requisição.");
      }
    }
    const parcelas = await tx.parcelaFinanceiro.findMany({ where: { lancamentoId: parcela.lancamentoId }, select: { pago: true, vencimento: true } });
    await tx.lancamentoFinanceiro.update({ where: { id: parcela.lancamentoId, contaId: ctx.contaId }, data: { status: resolveLancamentoStatusFromParcelas(parcelas) } });
    await syncVendasStatusByLancamentosFinanceiros(tx, ctx.contaId, [parcela.lancamentoId]);
    const lancamento = await tx.lancamentoFinanceiro.findFirstOrThrow({ where: { id: parcela.lancamentoId, contaId: ctx.contaId }, select: lancamentoSelect });
    return { parcelaId: id, lancamento: serializeLancamento(lancamento) };
  });
}
