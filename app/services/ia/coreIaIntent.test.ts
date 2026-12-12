import test from "node:test";
import assert from "node:assert/strict";
import {
  identifyCoreIaIntent,
  resolveCoreIaContext,
  applyCoreIaReadContext,
} from "./coreIaIntent";
import { resolveCoreIaPeriod, coreIaPeriodFromText } from "./coreIaPeriod";
const now = new Date("2026-12-12T12:00:00-03:00");
const history = (...turns: string[]) =>
  turns.map((text) => ({ role: "user", parts: [{ text }] }));
for (const [text, mode, entity] of [
  [
    "Quais são as pendências financeiras do mês?",
    "consulta",
    "lançamento financeiro",
  ],
  ["Gere um relatório financeiro em PDF", "relatório", "lançamento financeiro"],
  ["Crie um relatório de vendas em PDF", "relatório", "venda"],
  ["Como gerar um relatório de produtos?", "autoajuda", "produto"],
  ["Como foi o mês de vendas?", "análise", "venda"],
  ["Registra uma despesa de 50 reais", "cadastro", "lançamento financeiro"],
  ["Vendi 2 cafés para Maria", "cadastro", "venda"],
  ["Não cadastre nada, mostre o estoque", "consulta", "produto"],
  ["Quantas vendas foram criadas neste mês?", "consulta", "venda"],
  ["Gere um PDF dos produtos vendidos em novembro", "relatório", "produto"],
  ["DRE do mês em PDF", "relatório", "lançamento financeiro"],
  ["Crie um cliente João", "cadastro", "cliente"],
  ["Cadastre um serviço de instalação", "cadastro", "serviço"],
  ["Reponha 10 unidades no estoque", "cadastro", "produto"],
])
  test(`intenção: ${text}`, () =>
    assert.deepEqual(identifyCoreIaIntent(text), { mode, entity }));
test("herda módulo, pendências e período apenas quando há referência na conversa", () => {
  const c = resolveCoreIaContext(
    "gere isso em PDF",
    history("Quais as despesas pendentes de novembro de 2026?"),
    now,
  );
  assert.equal(c.reportTool, "gerarRelatorioFinanceiroPdf");
  assert.deepEqual(c.period, { inicio: "2026-11-01", fim: "2026-11-30" });
  assert.equal(c.financeDefaults.tipo, "DESPESA");
  assert.equal(c.financeDefaults.situacao, "PENDENTES");
  assert.deepEqual(
    applyCoreIaReadContext(
      c.reportTool!,
      { inicio: "2020-01-01", fim: "2020-01-02" },
      c,
    ),
    {
      inicio: "2026-11-01",
      fim: "2026-11-30",
      tipo: "DESPESA",
      situacao: "PENDENTES",
    },
  );
});
test("troca de assunto mantém o período referenciado, mas não a intenção de escrita ou filtros de outro módulo", () => {
  const c = resolveCoreIaContext(
    "agora as vendas em PDF",
    history("Quais as despesas pendentes de novembro?"),
    now,
  );
  assert.equal(c.entity, "venda");
  assert.equal(c.switched, true);
  assert.deepEqual(c.financeDefaults, {});
  assert.equal(c.period?.inicio, "2026-11-01");
  assert.equal(c.reportTool, "gerarRelatorioVendasPdf");
  assert.equal(
    resolveCoreIaContext(
      "e do mês passado?",
      history("Cadastre o cliente João"),
      now,
    ).mode,
    "consulta",
  );
});
test("esquecer o assunto limpa a herança e pedidos com três módulos não ficam presos ao primeiro", () => {
  const c = resolveCoreIaContext(
    "Esqueça isso, outro assunto",
    history("relatório de vendas de novembro em PDF"),
    now,
  );
  assert.equal(c.entity, "contexto da conversa");
  assert.equal(c.period, undefined);
  const multi = resolveCoreIaContext(
    "Gere relatórios de produtos, vendas e financeiro em PDF",
    [],
    now,
  );
  assert.equal(multi.reportTools.length, 3);
  assert.equal(multi.reportTool, undefined);
});
test("banco Caixa não altera o regime e consulta de pendências usa ferramenta própria", () => {
  assert.equal(
    resolveCoreIaContext("pendências da conta Caixa", [], now).financeDefaults
      .regime,
    undefined,
  );
  assert.equal(
    resolveCoreIaContext("contas a pagar do mês", [], now).queryTool,
    "consultarPendenciasFinanceiras",
  );
  assert.equal(
    resolveCoreIaContext("Como consultar contas a pagar?", [], now).queryTool,
    undefined,
  );
});
test("datas seguem Brasília, meses curtos, ano e intervalos explícitos", () => {
  assert.deepEqual(
    coreIaPeriodFromText("mês passado", new Date("2027-01-01T01:00:00Z")),
    { inicio: "2026-11-01", fim: "2026-11-30" },
  );
  assert.deepEqual(coreIaPeriodFromText("fevereiro de 2024", now), {
    inicio: "2024-02-01",
    fim: "2024-02-29",
  });
  assert.deepEqual(coreIaPeriodFromText("de 01/12/2026 a 11/12/2026", now), {
    inicio: "2026-12-01",
    fim: "2026-12-11",
  });
  assert.equal(coreIaPeriodFromText("ano passado", now)?.inicio, "2025-01-01");
  const p = resolveCoreIaPeriod({}, now);
  assert.equal(p.inicio.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(p.fim.toISOString(), "2027-01-01T02:59:59.999Z");
});
test("datas inválidas ou invertidas não viram um relatório de outro período", () => {
  for (const args of [
    { inicio: "2026-02-30" },
    { inicio: "2026-12-31", fim: "2026-12-01" },
    { inicio: "2020-01-01", fim: "2026-01-01" },
  ])
    assert.throws(() => resolveCoreIaPeriod(args, now));
  const c = resolveCoreIaContext(
    "relatório financeiro de 30/02/2026 em PDF",
    [],
    now,
  );
  assert.ok(c.periodError);
  assert.throws(() =>
    applyCoreIaReadContext("gerarRelatorioFinanceiroPdf", {}, c),
  );
});

test("consultas existentes recebem o período do contexto sem herdar um cadastro", () => {
  const c = resolveCoreIaContext(
    "Agora o resumo de vendas",
    history("Pendências financeiras de novembro"),
    now,
  );
  assert.deepEqual(applyCoreIaReadContext("getResumoVendas", {}, c), {
    inicio: "2026-11-01",
    fim: "2026-11-30",
  });
  assert.deepEqual(
    applyCoreIaReadContext("createVendaNova", { cliente: "Maria" }, c),
    { cliente: "Maria" },
  );
  for (const value of [
    "Faça uma venda de dois cafés",
    "Nova despesa de cinquenta reais",
  ])
    assert.equal(identifyCoreIaIntent(value).mode, "cadastro");
});

test("mudança de visão substitui filtros incompatíveis do relatório anterior", () => {
  const financial = resolveCoreIaContext(
    "Agora DRE em PDF em regime caixa",
    history("Despesas pendentes deste mês"),
    now,
  );
  assert.deepEqual(financial.financeDefaults, {
    visao: "DRE",
    regime: "CAIXA",
  });
  const catalog = resolveCoreIaContext(
    "Agora o catálogo atual de produtos em PDF",
    history("Produtos vendidos de novembro em PDF"),
    now,
  );
  assert.equal(catalog.productDefaults.visao, "CATALOGO");
  const sales = resolveCoreIaContext(
    "Gere isso em PDF",
    history("Vendas canceladas de novembro"),
    now,
  );
  assert.equal(
    (
      applyCoreIaReadContext("gerarRelatorioVendasPdf", {}, sales) as {
        situacao: string;
      }
    ).situacao,
    "CANCELADO",
  );
});
