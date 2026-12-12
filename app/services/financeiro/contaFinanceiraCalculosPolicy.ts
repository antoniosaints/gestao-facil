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
  // Relatórios de receitas/despesas contabilizam a compra original. Os dois lados
  // técnicos do pagamento da fatura são apenas movimentação de caixa, não outra compra.
  NOT: { lancamento: { origemSistema: 'CARTAO' } },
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

// Para o fluxo financeiro operacional: reservas e controles de cartão são internos.
export const parcelaDeContaOperacional = {
  // O débito de caixa ocorre pelo pagamento da fatura, uma única vez.
  // A compra mantém sua conta e seu vínculo, sem gerar outra saída no saldo.
  cartaoVinculo: { is: null },
  OR: [
    { ContaFinanceira: { is: { finalidade: 'OPERACIONAL', ignorarNosCalculos: false } } },
    { contaFinanceira: null, lancamento: { OR: [
      { contasFinanceiroId: null },
      { ContasFinanceiro: { is: { finalidade: 'OPERACIONAL', ignorarNosCalculos: false } } },
    ] } },
  ],
} satisfies Prisma.ParcelaFinanceiroWhereInput;
