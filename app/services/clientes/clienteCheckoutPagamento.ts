import { Prisma, type MetodoPagamento } from "../../../generated";
import { cobrancaError, valorEmCentavos } from "./clienteCobrancaPolicy";

/** Só um payment consultado no gateway materializa uma cobrança do checkout. */
export async function registrarEscolhaCheckout(
  tx: Prisma.TransactionClient,
  contaId: number,
  chargeUid: string,
  payment: {
    id: number;
    transaction_amount?: number | null;
    currency_id?: string | null;
    date_of_expiration?: string | null;
    payment_type_id?: string | null;
    transaction_details?: { external_resource_url?: string | null } | null;
    point_of_interaction?: {
      transaction_data?: {
        ticket_url?: string | null;
        qr_code?: string | null;
      } | null;
    } | null;
  },
) {
  const chave = `${contaId}:${chargeUid.slice(4)}`;
  await tx.$queryRaw(
    Prisma.sql`SELECT chave FROM CobrancaClienteSelecao WHERE chave=${chave} AND contaId=${contaId} FOR UPDATE`,
  );
  const selecao = await tx.cobrancaClienteSelecao.findFirst({
    where: { chave, contaId },
    include: { cobranca: true },
  });
  if (!selecao) throw cobrancaError("Seleção do checkout não encontrada.");
  const dados = selecao.dados as any;
  if (
    payment.currency_id !== "BRL" ||
    valorEmCentavos(payment.transaction_amount || 0) !==
      valorEmCentavos(dados.total)
  )
    throw cobrancaError("O pagamento não corresponde aos valores da seleção.");
  if (selecao.cobranca) {
    if (selecao.cobranca.idCobranca !== String(payment.id))
      throw cobrancaError(
        "Há outra tentativa de pagamento deste link. Revise a conciliação.",
      );
    return selecao.cobranca.id;
  }
  const parcelas = await tx.parcelaFinanceiro.findMany({
    where: {
      id: { in: dados.parcelaIds },
      lancamento: { contaId, clienteId: selecao.clienteId },
    },
    select: { id: true },
  });
  if (parcelas.length !== dados.parcelaIds.length)
    throw cobrancaError("Há parcelas indisponíveis na seleção.");
  const charge = await tx.cobrancasFinanceiras.create({
    data: {
      contaId,
      clienteId: selecao.clienteId,
      Uid: chargeUid,
      idCobranca: String(payment.id),
      valor: dados.total,
      gateway: "mercadopago",
      status: "PENDENTE",
      dataVencimento: payment.date_of_expiration
        ? new Date(payment.date_of_expiration)
        : selecao.expiraEm,
      externalLink:
        payment.transaction_details?.external_resource_url ||
        payment.point_of_interaction?.transaction_data?.ticket_url ||
        selecao.paymentLink,
      pixCopiaCola:
        payment.point_of_interaction?.transaction_data?.qr_code || null,
      lancamentoId: dados.parcelaIds[0],
      observacao: `Cobrança do checkout do cliente: ${dados.inicio} a ${dados.fim}`,
      clienteParcelas: {
        create: dados.parcelas.map((p: any) => ({
          parcelaId: p.id,
          valor: p.valor,
        })),
      },
    },
  });
  await tx.cobrancaClienteSelecao.update({
    where: { chave },
    data: { cobrancaId: charge.id },
  });
  return charge.id;
}
export function metodoCheckout(paymentType?: string | null): MetodoPagamento {
  return (
    (
      {
        ticket: "BOLETO",
        bank_transfer: "PIX",
        credit_card: "CARTAO",
        debit_card: "DEBITO",
        account_money: "GATEWAY",
        atm: "OUTRO",
      } as Record<string, MetodoPagamento>
    )[paymentType || ""] || "OUTRO"
  );
}
