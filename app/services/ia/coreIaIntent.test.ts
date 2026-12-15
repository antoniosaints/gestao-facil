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
const productQuestion = "Qual o nome do produto, preço e, se tiver, o estoque inicial e o estoque mínimo?";
const pendingProduct = [
  ...history("Quero cadastrar um produto"),
  { role: "model", parts: [{ text: productQuestion }] },
];

test("resposta com produto e preço de venda continua o cadastro solicitado", () => {
  for (const prompt of ["ssd 240gb no valor de 245,90 de venda", "SSD 240 GB, preço de venda R$ 245,90", "SSD 240gb por 245,90", "SSD 240GB"]) {
    const context = resolveCoreIaContext(prompt, pendingProduct, now);
    assert.equal(context.mode, "cadastro", prompt);
    assert.equal(context.entity, "produto", prompt);
    assert.equal(context.writeTool, "createProdutoNovo", prompt);
    assert.equal(context.continuingWrite, true, prompt);
    assert.equal(context.switched, false, prompt);
  }
  assert.equal(resolveCoreIaContext("ssd 240gb no valor de 245,90 de venda", [], now).mode, "consulta");
});

test("complementos sucessivos preservam a operação inclusive em reposições", () => {
  const partial = [...pendingProduct, ...history("SSD 240GB"), { role: "model", parts: [{ text: "Qual o preço de venda?" }] }];
  assert.equal(resolveCoreIaContext("245,90", partial, now).writeTool, "createProdutoNovo");
  const restock = [...history("Reponha o produto SSD 240GB"), { role: "model", parts: [{ text: "Qual a quantidade e o custo unitário?" }] }];
  assert.equal(resolveCoreIaContext("10 unidades por 150 reais", restock, now).writeTool, "createReposicaoEstoqueProduto");
  const questionRequest = [...history("Pode cadastrar um produto?"), { role: "model", parts: [{ text: productQuestion }] }];
  assert.equal(resolveCoreIaContext("SSD 240GB por 245,90", questionRequest, now).mode, "cadastro");
});

test("categoria Venda continua o lançamento financeiro sem mudar para vendas", () => {
  const turns = [
    ...history("Lance uma entrada de 300 reais na Nubank"),
    { role: "model", parts: [{ text: "Qual a descrição e a categoria dessa entrada?" }] },
    ...history("venda de ssd na nubank, a categoria escolhe ai"),
    { role: "model", parts: [{ text: "Para registrar a entrada de R$ 300,00 referente à venda de SSD na conta Nubank, preciso que você confirme a categoria. Por favor, me informe a categoria correta para essa entrada." }] },
  ];
  for (const category of ["venda", "serviços", "produtos", "cliente", "Categoria: venda"]) {
    const c = resolveCoreIaContext(category, turns, now);
    assert.equal(c.writeTool, "createLancamentoFinanceiro", category);
    assert.equal(c.entity, "lançamento financeiro", category);
    assert.equal(c.continuingWrite, true, category);
  }
  for (const newRequest of ["Mostre minhas vendas", "Qual o total de vendas?", "Vendi 2 SSDs", "Cadastre um cliente", "Cancele", "sim"]) {
    assert.notEqual(resolveCoreIaContext(newRequest, turns, now).writeTool, "createLancamentoFinanceiro", newRequest);
  }
  assert.notEqual(resolveCoreIaContext("venda", [], now).mode, "cadastro");
});

test("perguntas novas, consultas, ajuda e cancelamentos não continuam a escrita", () => {
  for (const prompt of ["Qual o estoque atual?", "estoque atual", "catálogo atual", "Mostre as vendas do mês", "Gere um PDF de produtos", "Analise minhas vendas", "Como cadastrar um produto?", "e do mês passado?", "Não cadastre nada", "Não quero cadastrar", "Cancele", "Esqueça isso, outro assunto", "sim", "ok"]) {
    const context = resolveCoreIaContext(prompt, pendingProduct, now);
    assert.equal(context.continuingWrite, false, prompt);
    assert.notEqual(context.mode, "cadastro", prompt);
  }
  const sale = resolveCoreIaContext("Vendi dois cafés para Maria", pendingProduct, now);
  assert.equal(sale.entity, "venda");
  assert.equal(sale.writeTool, "createVendaNova");
});

test("não reutiliza cadastro já revisado, confirmado, cancelado ou interrompido", () => {
  for (const barrier of [
    { role: "model", parts: [{ text: "Revisão pendente, sem gravação: Cadastrar produto. Nome: SSD" }] },
    ...history("Confirmar operação revisada", "Cancelar operação revisada", "Mostre as vendas do mês", "Não cadastre nada"),
    { role: "model", parts: [{ text: "Cadastrar produto: cadastro concluído com sucesso." }] },
  ]) {
    const context = resolveCoreIaContext("SSD 240GB por 245,90", [...pendingProduct, barrier, { role: "model", parts: [{ text: productQuestion }] }], now);
    assert.notEqual(context.mode, "cadastro", JSON.stringify(barrier));
  }
  const unrelated = [...history("Cadastre um produto"), { role: "model", parts: [{ text: "Como posso ajudar você?" }] }];
  assert.notEqual(resolveCoreIaContext("SSD 240GB por 245,90", unrelated, now).mode, "cadastro");
});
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
    modelo: 1,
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

test("DRE preserva período e modelo nos pedidos de PDF e substitui o modelo ao retomar", () => {
  const first = "Gere o DRE modelo 01 de novembro de 2026 em PDF";
  const one = resolveCoreIaContext(first, [], now);
  assert.equal(one.reportTool, "gerarRelatorioFinanceiroPdf");
  assert.equal(one.financeDefaults.modelo, 1);
  assert.equal(one.financeDefaults.visao, "DRE");
  const two = resolveCoreIaContext("Agora o modelo 02 em PDF", history(first), now);
  assert.equal(two.reportTool, "gerarRelatorioFinanceiroPdf");
  assert.deepEqual(applyCoreIaReadContext("gerarRelatorioFinanceiroPdf", { modelo: 1, inicio: "2020-01-01" }, two), {
    modelo: 2, visao: "DRE", regime: "COMPETENCIA", inicio: "2026-11-01", fim: "2026-11-30",
  });
  const switched = resolveCoreIaContext("Agora as vendas em PDF", history(first), now);
  assert.equal((applyCoreIaReadContext("gerarRelatorioVendasPdf", {}, switched) as { modelo?: number }).modelo, undefined);
  const invalid = resolveCoreIaContext("DRE modelo 3 deste mês em PDF", [], now);
  assert.equal(invalid.financeDefaults.modelo, 3);
  const defaults = resolveCoreIaContext("Gere o DRE em PDF", [], now);
  assert.equal((applyCoreIaReadContext("gerarRelatorioFinanceiroPdf", { modelo: 2, regime: "CAIXA" }, defaults) as any).modelo, 1);
  assert.equal(defaults.financeDefaults.regime, "COMPETENCIA");
  const short = resolveCoreIaContext("Gere DRE02 deste mês em PDF", [], now);
  assert.equal(short.reportTool, "gerarRelatorioFinanceiroPdf");
  assert.equal(short.financeDefaults.modelo, 2);
});

const stockOffer = 'O produto "ssd 240gb" foi encontrado. Nome: ssd de 240 gb. Estoque: 0. Você gostaria de dar entrada neste produto? Se sim, qual a quantidade e, se tiver, o número da nota fiscal e o valor por unidade?';
test("quantidade aceita a reposição oferecida para o produto encontrado", () => {
  for (const first of ["ssd 240gb", "Busque o produto SSD 240GB"]) {
    const turns = [...history(first), { role: "model", parts: [{ text: stockOffer }] }];
    for (const quantity of ["10", "10 unidades", "sim, 10", "10,5 unidades por 150 reais"]) {
      const c = resolveCoreIaContext(quantity, turns, now);
      assert.equal(c.mode, "cadastro", `${first}: ${quantity}`);
      assert.equal(c.entity, "produto");
      assert.equal(c.writeTool, "createReposicaoEstoqueProduto");
      assert.equal(c.continuingWrite, true);
    }
    for (const interrupt of ["Qual o estoque atual?", "Gere um PDF de produtos", "Cancele", "Não quero repor", "sim", "ok"]) {
      const c = resolveCoreIaContext(interrupt, turns, now);
      assert.notEqual(c.mode, "cadastro", interrupt);
    }
  }
});

test("preserva a operação quando nome e quantidade são respondidos em mensagens separadas", () => {
  const turns = [
    ...history("ssd 240gb"), { role: "model", parts: [{ text: stockOffer }] },
    ...history("10"), { role: "model", parts: [{ text: "Para qual produto você gostaria de dar entrada no estoque? Preciso do nome do produto e a quantidade." }] },
  ];
  assert.equal(resolveCoreIaContext("ssd de 240 gb", turns, now).writeTool, "createReposicaoEstoqueProduto");
  const nameFirst = [...turns, ...history("ssd de 240 gb"), { role: "model", parts: [{ text: "Qual a quantidade?" }] }];
  assert.equal(resolveCoreIaContext("10", nameFirst, now).writeTool, "createReposicaoEstoqueProduto");
  const interrupted = [...turns, ...history("Mostre minhas vendas"), { role: "model", parts: [{ text: "Qual o nome do produto?" }] }];
  assert.notEqual(resolveCoreIaContext("ssd 240gb", interrupted, now).mode, "cadastro");
});
