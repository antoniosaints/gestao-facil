import type { Prisma } from "../../../generated";

type ParcelaComConta = {
  contaFinanceira: number | null;
  lancamento: { contasFinanceiroId: number | null };
};

export function contaFinanceiraEfetivaId(parcela: ParcelaComConta) {
  return parcela.contaFinanceira ?? parcela.lancamento.contasFinanceiroId;
}

export function parcelaDaContaFinanceira(contaFinanceiraId: number): Prisma.ParcelaFinanceiroWhereInput {
  return {
    OR: [
      { contaFinanceira: contaFinanceiraId },
      { contaFinanceira: null, lancamento: { contasFinanceiroId: contaFinanceiraId } },
    ],
  };
}

// A conta da parcela tem precedência. Parcelas sem conta em ambos os níveis
// continuam nos cálculos, assim como antes da introdução desta configuração.
export const parcelaDeContaContabilizada = {
  // Reservas e pagamentos legados de cartão movimentam saldos, sem representar
  // receita ou despesa operacional para o DRE e os relatórios de resultado.
  NOT: { lancamento: { origemSistema: { in: ['CARTAO', 'CAIXINHA'] } } },
  OR: [
    { ContaFinanceira: { is: { ignorarNosCalculos: false } } },
    {
      contaFinanceira: null,
      lancamento: {
        OR: [
          { contasFinanceiroId: null },
          { ContasFinanceiro: { is: { ignorarNosCalculos: false } } },
        ],
      },
    },
  ],
} satisfies Prisma.ParcelaFinanceiroWhereInput;

export function contaIgnoradaDaParcela(parcela: ParcelaComConta, contasIgnoradas: ReadonlySet<number>) {
  const id = contaFinanceiraEfetivaId(parcela);
  return id !== null && contasIgnoradas.has(id);
}

// Só os pagamentos legados possuem uma movimentação de caixa separada.
export const parcelaSemBaixaLegadaCartao = {
  OR: [
    { cartaoVinculo: { is: null } },
    { cartaoVinculo: { is: { pagamentoIndividualId: null, fatura: { is: {
      OR: [{ paga: false }, { pagamentoId: null }],
    } } } } },
  ],
} satisfies Prisma.ParcelaFinanceiroWhereInput;

export const cartaoVinculoSaldoSelect = {
  id: true, pagamentoIndividualId: true,
  fatura: { select: { paga: true, pagamentoId: true } },
} satisfies Prisma.CartaoParcelaSelect;

export type VinculoSaldoCartao = {
  id: number; pagamentoIndividualId?: number | null;
  fatura?: { paga: boolean; pagamentoId?: number | null };
};
export function parcelaTemBaixaLegadaCartao(parcela: { cartaoVinculo?: VinculoSaldoCartao | null }) {
  const v = parcela.cartaoVinculo;
  return Boolean(v && (v.pagamentoIndividualId || (v.fatura?.paga && v.fatura.pagamentoId)));
}

// Para o fluxo financeiro operacional: reservas e controles de cartão são internos.
export const parcelaDeContaOperacional = {
  AND: [parcelaSemBaixaLegadaCartao],
  OR: [
    { ContaFinanceira: { is: { finalidade: 'OPERACIONAL', ignorarNosCalculos: false } } },
    { contaFinanceira: null, lancamento: { OR: [
      { contasFinanceiroId: null },
      { ContasFinanceiro: { is: { finalidade: 'OPERACIONAL', ignorarNosCalculos: false } } },
    ] } },
  ],
} satisfies Prisma.ParcelaFinanceiroWhereInput;
