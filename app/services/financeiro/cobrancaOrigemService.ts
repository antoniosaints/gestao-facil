import type { Prisma } from "../../../generated";

const lancamentoSelect = {
  id: true, Uid: true,
  venda: { select: { id: true, Uid: true } },
  emprestimoSaida: { select: { id: true } },
  emprestimoRecebimento: { select: { emprestimo: { select: { id: true } } } },
  assinaturaCiclos: { select: { assinatura: { select: { id: true, Uid: true } } } },
  ReservaGeral: { select: { id: true } },
} satisfies Prisma.LancamentoFinanceiroSelect;

/** Mesmos vínculos na tabela e nos cards; sem consultas por linha. */
export const cobrancaOrigemInclude = {
  Cliente: { select: { id: true, nome: true } },
  Venda: true,
  Ordemservico: true,
  LancamentoParcela: { include: { lancamento: { select: lancamentoSelect } } },
  clienteParcelas: { select: { parcela: { select: { lancamento: { select: lancamentoSelect } } } } },
  assinaturaCiclos: { select: { assinatura: { select: { id: true, Uid: true } } } },
  Reserva: { select: { id: true } },
  ReservaGeral: { select: { id: true } },
  ReservaPagamento: { select: { Reserva: { select: { id: true } } } },
  cobrancasOnAgendamentos: { select: { agendamento: { select: { id: true } } } },
  PedidoLoja: { select: { id: true, Uid: true } },
  RestaurantePedido: { select: { id: true, codigo: true } },
} satisfies Prisma.CobrancasFinanceirasInclude;

type Cobranca = Prisma.CobrancasFinanceirasGetPayload<{ include: typeof cobrancaOrigemInclude }>;
export type OrigemCobranca = { tipo: "lancamento" | "venda" | "ordem" | "emprestimo" | "assinatura" | "reserva" | "reservaArena" | "pedidoLoja" | "pedidoRestaurante"; id: number; label: string };

export function origensDaCobranca(cobranca: Cobranca): OrigemCobranca[] {
  const origens = new Map<string, OrigemCobranca>();
  function add(tipo: OrigemCobranca["tipo"], item: { id: number } | null | undefined, label: string) {
    if (item && Number.isSafeInteger(item.id) && item.id > 0) origens.set(`${tipo}:${item.id}`, { tipo, id: item.id, label });
  }
  function lancamento(item: NonNullable<Cobranca["LancamentoParcela"]>["lancamento"] | undefined) {
    if (!item) return;
    add("lancamento", item, `Lançamento ${item.Uid || `#${item.id}`}`);
    add("venda", item.venda, `Venda ${item.venda?.Uid || `#${item.venda?.id}`}`);
    const loan = item.emprestimoRecebimento?.emprestimo || item.emprestimoSaida;
    add("emprestimo", loan, `Empréstimo #${loan?.id}`);
    for (const ciclo of item.assinaturaCiclos || []) add("assinatura", ciclo.assinatura, `Contrato ${ciclo.assinatura.Uid}`);
    add("reserva", item.ReservaGeral, `Reserva #${item.ReservaGeral?.id}`);
  }
  lancamento(cobranca.LancamentoParcela?.lancamento);
  for (const item of cobranca.clienteParcelas || []) lancamento(item.parcela.lancamento);
  add("venda", cobranca.Venda, `Venda ${cobranca.Venda?.Uid || `#${cobranca.Venda?.id}`}`);
  add("ordem", cobranca.Ordemservico, `OS ${cobranca.Ordemservico?.Uid || `#${cobranca.Ordemservico?.id}`}`);
  for (const ciclo of cobranca.assinaturaCiclos || []) add("assinatura", ciclo.assinatura, `Contrato ${ciclo.assinatura.Uid}`);
  const reserva = cobranca.ReservaGeral || cobranca.ReservaPagamento?.Reserva;
  add("reserva", reserva, `Reserva #${reserva?.id}`);
  add("reservaArena", cobranca.Reserva, `Reserva Arena #${cobranca.Reserva?.id}`);
  for (const item of cobranca.cobrancasOnAgendamentos || []) add("reservaArena", item.agendamento, `Reserva Arena #${item.agendamento.id}`);
  add("pedidoLoja", cobranca.PedidoLoja, `Pedido ${cobranca.PedidoLoja?.Uid || `#${cobranca.PedidoLoja?.id}`}`);
  add("pedidoRestaurante", cobranca.RestaurantePedido, `Pedido ${cobranca.RestaurantePedido?.codigo || `#${cobranca.RestaurantePedido?.id}`}`);
  return [...origens.values()];
}
