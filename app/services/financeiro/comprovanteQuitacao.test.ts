import assert from "node:assert/strict";
import { test } from "node:test";
import Decimal from "decimal.js";
import {
  carregarComprovanteQuitacao,
  parseComprovanteInput,
} from "./comprovanteQuitacaoService";
import { gerarComprovanteQuitacaoPdf } from "./comprovanteQuitacaoPdf";

function fixture() {
  const calls: any[] = [];
  const parent = {
    id: 12,
    Uid: "FIN_TESTE",
    descricao: "Mensalidade de serviço",
    tipo: "RECEITA",
    formaPagamento: "DINHEIRO",
    recorrente: true,
    recorrencia: null,
    cliente: { nome: "Cliente Teste", documento: "123.456.789-00" },
    parcelas: [0, 1, 2].map((numero) => ({
      id: 80 + numero,
      numero,
      descricao: null,
      pago: numero < 2,
      valor: new Decimal("50.25"),
      valorPago: numero === 1 ? new Decimal("40.10") : null,
      vencimento: new Date("2026-12-10T03:00:00Z"),
      dataPagamento: numero < 2 ? new Date("2026-12-11T02:59:59Z") : null,
      formaPagamento: numero === 1 ? "PIX" : null,
    })),
  };
  const empresa = {
    nome: "Empresa Teste",
    nomeFantasia: "Empresa QA",
    documento: "12.345.678/0001-00",
    telefone: "(11) 99999-9999",
    email: "qa@example.invalid",
    endereco: "Rua Teste, 100",
    profile: null,
  };
  const db: any = {
    lancamentoFinanceiro: {
      findFirst: async (args: any) => {
        calls.push(args);
        const where = args.where;
        return where.contaId === 7 &&
          (where.id === 12 ||
            parent.parcelas.some((p) => p.id === where.parcelas?.some.id))
          ? parent
          : null;
      },
    },
    contas: {
      findUnique: async (args: any) => {
        assert.deepEqual(args.where, { id: 7 });
        return empresa;
      },
    },
  };
  return { db, parent, empresa, calls };
}

test("valida ID, papel e mensagem antes de consultar os dados", () => {
  assert.deepEqual(parseComprovanteInput("12", {}), {
    id: 12,
    formato: "A4",
    mensagem: "",
  });
  assert.deepEqual(
    parseComprovanteInput("12", { formato: "80mm", mensagem: " Obrigado! " }),
    { id: 12, formato: "80mm", mensagem: "Obrigado!" },
  );
  for (const id of ["0", "-1", "12abc", "1.5", "2147483648", undefined])
    assert.throws(() => parseComprovanteInput(id, {}), { status: 400 });
  assert.throws(() => parseComprovanteInput("12", { formato: "A6" }), {
    status: 400,
  });
  assert.throws(() => parseComprovanteInput("12", { mensagem: {} }), {
    status: 400,
  });
  assert.throws(
    () => parseComprovanteInput("12", { mensagem: "a".repeat(2001) }),
    { status: 400 },
  );
});

test("comprovante do lançamento soma apenas quitações com valorPago e fallback legado", async () => {
  const f = fixture();
  const data = await carregarComprovanteQuitacao(f.db, 7, 12, "lancamento");
  assert.equal(data.total, 90.35);
  assert.deepEqual(
    data.parcelas.map((p) => p.id),
    [80, 81],
  );
  assert.equal(data.emAberto, 1);
  assert.deepEqual(
    data.parcelas.map((p) => p.formaPagamento),
    ["DINHEIRO", "PIX"],
  );
  assert.deepEqual(f.calls[0].where, { contaId: 7, id: 12 });
  assert.equal(f.parent.parcelas[1].valor.toString(), "50.25");
});

test("comprovante individual contém somente a parcela solicitada da própria conta", async () => {
  const f = fixture();
  const data = await carregarComprovanteQuitacao(f.db, 7, 81, "parcela");
  assert.equal(data.total, 40.1);
  assert.equal(data.parcelaId, 81);
  assert.deepEqual(
    data.parcelas.map((p) => p.id),
    [81],
  );
  assert.deepEqual(f.calls[0].where, {
    contaId: 7,
    parcelas: { some: { id: 81 } },
  });
});

test("recusa parcela pendente/estornada, lançamento sem quitação e IDs de outra conta", async () => {
  const f = fixture();
  await assert.rejects(carregarComprovanteQuitacao(f.db, 7, 82, "parcela"), {
    status: 409,
  });
  await assert.rejects(carregarComprovanteQuitacao(f.db, 8, 12, "lancamento"), {
    status: 404,
  });
  await assert.rejects(carregarComprovanteQuitacao(f.db, 8, 81, "parcela"), {
    status: 404,
  });
  await assert.rejects(carregarComprovanteQuitacao(f.db, 7, 999, "parcela"), {
    status: 404,
  });
  f.parent.parcelas.forEach((p) => {
    p.pago = false;
    p.valorPago = null;
  });
  await assert.rejects(carregarComprovanteQuitacao(f.db, 7, 81, "parcela"), {
    status: 409,
  });
  await assert.rejects(carregarComprovanteQuitacao(f.db, 7, 12, "lancamento"), {
    status: 409,
  });
});

test("preserva quitação de valor zero e ausência de data sem inventar pagamento", async () => {
  const f = fixture();
  f.parent.parcelas[1].valorPago = new Decimal(0);
  f.parent.parcelas[1].dataPagamento = null;
  const data = await carregarComprovanteQuitacao(f.db, 7, 81, "parcela");
  assert.equal(data.total, 0);
  assert.equal(data.parcelas[0].dataPagamento, null);
});

test("gera PDFs A4 e 80mm com dimensões reais e conteúdo extenso sem erro", async () => {
  const f = fixture();
  const data = await carregarComprovanteQuitacao(f.db, 7, 12, "lancamento");
  for (const formato of ["A4", "80mm"] as const) {
    const pdf = await gerarComprovanteQuitacaoPdf(data, {
      formato,
      mensagem: "Mensagem de quitação. ".repeat(90),
    });
    const source = pdf.toString("latin1");
    assert.ok(source.startsWith("%PDF-"));
    assert.ok(source.includes("%%EOF"));
    const box = source.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
    assert.ok(box);
    assert.ok(
      Math.abs(Number(box[1]) - (formato === "A4" ? 595.28 : 226.771654)) <
        0.02,
    );
    if (formato === "A4") assert.equal(Number(box[2]), 841.89);
    else assert.ok(Number(box[2]) > 283);
  }
});
