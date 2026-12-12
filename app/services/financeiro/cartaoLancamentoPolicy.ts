import type { Prisma } from "../../../generated/client";

export const cartaoVinculoInclude = {
  fatura: {
    select: {
      id: true,
      referencia: true,
      vencimento: true,
      paga: true,
      cartao: { select: { id: true, nome: true, final: true, cor: true } },
    },
  },
} satisfies Prisma.CartaoParcelaInclude;

type Despesa = {
  tipo: string;
  origemSistema: string;
  ignorado: boolean;
  recorrencia?: unknown;
  parcelas: Array<{
    pago: boolean;
    ignorado: boolean;
    cartaoVinculo?: unknown;
  }>;
};
export function impedimentoVinculoCartao(item: Despesa) {
  if (
    item.tipo !== "DESPESA" ||
    ["EMPRESTIMO", "CAIXINHA", "CARTAO"].includes(item.origemSistema)
  )
    return "Selecione uma despesa avulsa ou parcelada disponível para o cartão.";
  if (item.recorrencia)
    return "Despesas recorrentes são gerenciadas pela recorrência. Selecione uma despesa avulsa ou parcelada.";
  if (item.ignorado || item.parcelas.some((p) => p.ignorado))
    return "Reative a despesa e suas parcelas nos cálculos antes de vincular.";
  if (!item.parcelas.length)
    return "Esta despesa não possui parcelas para vincular.";
  if (item.parcelas.some((p) => p.cartaoVinculo))
    return "Esta despesa já está vinculada a um cartão.";
  if (item.parcelas.some((p) => p.pago))
    return "Despesa com pagamento registrado. Estorne o pagamento antes de vincular à fatura para evitar uma baixa duplicada.";
  return null;
}
