import test from "node:test";
import assert from "node:assert/strict";
import { CoreIaReportService } from "./coreIaReportService";
import { reportFixture, reportNow } from "./__fixtures__/coreIaReports";
import { coreIaReportAttachment } from "./coreIaReportsPolicy";
const month = { inicio: "2026-12-01", fim: "2026-12-31" };
test("pendências incluem vencimentos do mês de lançamentos antigos e excluem outras empresas, ignorados e controles internos", async () => {
  const { db, queries } = reportFixture();
  const s = new CoreIaReportService(db);
  const r = await s.pendencias(10, month, reportNow);
  assert.equal(r.totais.aReceber.replace(/\s/g, ""), "R$270,00");
  assert.equal(r.totais.aPagar.replace(/\s/g, ""), "R$100,00");
  assert.equal(r.totais.atrasadoAPagar.replace(/\s/g, ""), "R$100,00");
  assert.equal(r.totais.parcelas, 3);
  assert.equal(r.itens.length, 3);
  assert.ok(!JSON.stringify(r).includes("777"));
  assert.ok(!JSON.stringify(r).includes("888"));
  const q = queries.find((q) => q.name === "parcelas" && q.take === 40);
  assert.equal(q.where.lancamento.contaId, 10);
  assert.equal(q.where.lancamento.dataLancamento, undefined);
  assert.match(JSON.stringify(q.where), /OPERACIONAL/);
});
test("cada relatório gera um PDF real e não modifica dados", async () => {
  const { db, queries } = reportFixture();
  const s = new CoreIaReportService(db);
  for (const promise of [
    s.produtos(10, {}, reportNow),
    s.produtos(10, { visao: "ESTOQUE_BAIXO" }, reportNow),
    s.produtos(10, { ...month, visao: "VENDIDOS" }, reportNow),
    s.vendas(10, month, reportNow),
    s.financeiro(10, { ...month, situacao: "PENDENTES" }, reportNow),
  ]) {
    const r = await promise;
    const a = coreIaReportAttachment(r.attachment);
    assert.equal(
      Buffer.from(a.data, "base64").subarray(0, 5).toString(),
      "%PDF-",
    );
    assert.ok(a.size > 1000 && a.size < 2 * 1024 * 1024);
  }
  assert.ok(
    queries
      .filter((q) => q.name === "vendas")
      .every((q) => q.where.contaId === 10),
  );
  const low = queries.find((q) => q.name === "produtos" && q.where.estoque);
  assert.equal(low.where.controlaEstoque, true);
});
test("regime caixa usa data de pagamento e valor pago com fallback legado", async () => {
  const { db, queries } = reportFixture();
  const s = new CoreIaReportService(db);
  const r = await s.financeiro(10, { ...month, regime: "CAIXA" }, reportNow);
  assert.equal(r.resumo.quantidade, 2);
  const q = queries.find((q) => q.name === "parcelas" && q.take === 1000);
  assert.ok(q.where.dataPagamento);
  assert.equal(q.where.vencimento, undefined);
  assert.equal(q.where.pago, true);
  assert.ok(queries.some((q) => q._sum?.valorPago));
  await assert.rejects(
    s.financeiro(
      10,
      { ...month, regime: "CAIXA", situacao: "PENDENTES" },
      reportNow,
    ),
    /Pendências/,
  );
});
test("DRE anexa os modelos padrão, com o período e a empresa autenticada", async () => {
  const { db } = reportFixture();
  const calls: any[] = [];
  const buffer = Buffer.from("%PDF-1.3\nmodelo padrão");
  const dre = async (id: number, periodo: any, modelo: 1 | 2) => {
    calls.push({ id, periodo, modelo });
    return { buffer, filename: `dre-modelo-${modelo}.pdf` };
  };
  const service = new CoreIaReportService(db, dre);
  for (const modelo of [1, 2, "01", "02"] as const) {
    const r = await service.financeiro(10, { ...month, visao: "DRE", modelo }, reportNow);
    assert.equal(calls.at(-1).id, 10);
    assert.equal(calls.at(-1).modelo, Number(modelo));
    assert.equal(calls.at(-1).periodo.inicio.toISOString(), "2026-12-01T03:00:00.000Z");
    assert.equal(calls.at(-1).periodo.fim.toISOString(), "2027-01-01T02:59:59.999Z");
    assert.deepEqual(Buffer.from(coreIaReportAttachment(r.attachment).data, "base64"), buffer);
    assert.equal(r.resumo.regime, "COMPETENCIA");
    assert.equal(r.resumo.modelo, Number(modelo));
  }
  await service.financeiro(10, { visao: "DRE" }, reportNow);
  assert.equal(calls.at(-1).modelo, 1);
  assert.equal(calls.at(-1).periodo.inicio.toISOString(), "2026-12-01T03:00:00.000Z");
  const before = calls.length;
  for (const fields of [{ modelo: 3 }, { regime: "CAIXA" }, { tipo: "DESPESA" }, { busca: "outro" }, { situacao: "PAGOS" }, { contaId: 99 }])
    await assert.rejects(service.financeiro(10, { ...month, visao: "DRE", ...fields }, reportNow));
  assert.equal(calls.length, before, "não gera um DRE diferente quando os filtros são incompatíveis");
  await assert.rejects(
    new CoreIaReportService(db).financeiro(10, { visao: "DRE" }, reportNow),
    /indisponível/,
  );
});
test("datas ruins e filtros desconhecidos não geram PDFs com escopo diferente", async () => {
  const { db } = reportFixture();
  const s = new CoreIaReportService(db);
  await assert.rejects(s.vendas(10, { inicio: "2026-02-30" }, reportNow));
  await assert.rejects(s.produtos(10, { contaId: 99 }, reportNow));
  await assert.rejects(s.financeiro(10, { ...month, tipo: "SQL" }, reportNow));
});

test("rodapé permanece na página do relatório, sem páginas extras vazias", async () => {
  const { renderCoreIaReportPdf } = await import("./coreIaReportPdf");
  const view = {
    title: "Conferência de paginação",
    subtitle: "Dados fictícios",
    criteria: [],
    metrics: [],
    columns: [{ label: "Descrição", width: 515.28 }],
    rows: [["Um registro"]],
  };
  const count = (data: string) =>
    (
      Buffer.from(data, "base64")
        .toString("latin1")
        .match(/\/Type \/Page\b/g) ?? []
    ).length;
  const single = await renderCoreIaReportPdf(view, "pagina.pdf", reportNow);
  assert.equal(count(single.data), 1);
  const many = await renderCoreIaReportPdf(
    {
      ...view,
      rows: Array.from({ length: 80 }, (_, i) => [`Registro ${i + 1}`]),
    },
    "paginas.pdf",
    reportNow,
  );
  assert.ok(count(many.data) > 1);
  assert.ok(count(many.data) < 6);
});
