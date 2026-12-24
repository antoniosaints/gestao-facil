import assert from "node:assert/strict";
import { test } from "node:test";
import { origensDaCobranca } from "./cobrancaOrigemService";

test("cobrança de parcela abre o lançamento correto, não o ID da parcela", () => {
  const result = origensDaCobranca({ lancamentoId: 500, LancamentoParcela: { id: 500, lancamentoId: 20,
    lancamento: { id: 20, Uid: "FIN_20" } } } as any);
  assert.deepEqual(result, [{ tipo: "lancamento", id: 20, label: "Lançamento FIN_20" }]);
});

test("reúne origens indiretas e deduplica os lançamentos de cobranças agrupadas", () => {
  const lancamento = { id: 20, Uid: "FIN_20", venda: { id: 30, Uid: "VEN_30" },
    emprestimoRecebimento: { emprestimo: { id: 40, codigo: "EMP_40" } } };
  const result = origensDaCobranca({
    LancamentoParcela: { lancamento }, Venda: lancamento.venda,
    clienteParcelas: [{ parcela: { lancamento } }, { parcela: { lancamento: { id: 21, Uid: "FIN_21" } } }],
  } as any);
  assert.deepEqual(result.map(o => `${o.tipo}:${o.id}`), ["lancamento:20", "venda:30", "emprestimo:40", "lancamento:21"]);
});

test("inclui OS, contrato, reservas e pedidos pelos vínculos existentes", () => {
  const result = origensDaCobranca({
    Ordemservico: { id: 1, Uid: "OS_1" }, assinaturaCiclos: [{ assinatura: { id: 2, Uid: "ASC_2" } }],
    ReservaPagamento: { Reserva: { id: 3 } }, Reserva: { id: 4 },
    cobrancasOnAgendamentos: [{ agendamento: { id: 4 } }, { agendamento: { id: 5 } }],
    PedidoLoja: { id: 6, Uid: "PED_6" }, RestaurantePedido: { id: 7, codigo: "R_7" },
  } as any);
  assert.deepEqual(result.map(o => `${o.tipo}:${o.id}`), ["ordem:1", "assinatura:2", "reserva:3", "reservaArena:4", "reservaArena:5", "pedidoLoja:6", "pedidoRestaurante:7"]);
});

test("não inventa origens com base na observação, em vínculos ausentes ou IDs inválidos", () => {
  assert.deepEqual(origensDaCobranca({ observacao: "Venda #123", lancamentoId: 500 } as any), []);
  assert.deepEqual(origensDaCobranca({ Venda: { id: -1 }, PedidoLoja: { id: NaN } } as any), []);
});
