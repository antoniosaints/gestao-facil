import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runCoreIaAgent } from "./coreIaAgent";
import { CoreIaActions } from "./coreIaActions";
import { requiredToolPermission } from "./coreIaToolPolicy";
import type { CustomData } from "../../helpers/getCustomRequest";
const user = { contaId: 10, userId: 7 } as CustomData;
const file = () => {
  const b = Buffer.from("%PDF-1.4\nfixture");
  return {
    id: randomUUID(),
    name: "relatorio.pdf",
    title: "Relatório",
    mimeType: "application/pdf",
    size: b.length,
    data: b.toString("base64"),
  };
};
const reply = (calls?: any[], text = "Resposta") => ({
  response: { functionCalls: () => calls, text: () => text },
});
function fixture(steps: any[], options: any = {}) {
  const sent: any[] = [],
    readCalls: any[] = [],
    prepared: any[] = [],
    saved: any[] = [];
  const deps: any = {
    chat: {
      sendMessage: async (...args: any[]) => {
        sent.push(args);
        return steps.shift() ?? reply(undefined, "Não foi possível concluir.");
      },
      getHistory: async () => [
        { role: "user", parts: [{ text: "Pedido atual" }] },
      ],
    },
    actions: new CoreIaActions(
      {
        put: async (k, a) => {
          saved.push(a);
        },
        get: async () => null,
        claim: async () => false,
      },
      async () => ({ response: {} }),
    ),
    authorize: async () => options.authorized !== false,
    knownTools: new Set([
      "createClienteNovo",
      "getProdutosSistema",
      "consultarPendenciasFinanceiras",
      "gerarRelatorioProdutosPdf",
      "gerarRelatorioVendasPdf",
      "gerarRelatorioFinanceiroPdf",
    ]),
    prepare: async (...args: any[]) => {
      prepared.push(args);
      return {
        name: "createClienteNovo",
        args: { nome: "João" },
        title: "Cliente",
        fields: [],
      };
    },
    read: async (...args: any[]) => {
      readCalls.push(args);
      return (
        options.response ?? { attachment: file(), resumo: { quantidade: 1 } }
      );
    },
    ...options,
  };
  return { deps, sent, readCalls, prepared, saved };
}
test("PDF real sai no HTTP e não é reenviado ao modelo nem colocado no histórico", async () => {
  const f = file();
  const t = fixture([reply([{ name: "gerarRelatorioVendasPdf", args: {} }])], {
    requiredReadTool: "gerarRelatorioVendasPdf",
    response: { attachment: f, resumo: { quantidade: 1 } },
  });
  const r = await runCoreIaAgent("Gere vendas em PDF", user, t.deps);
  assert.equal(r.attachments?.length, 1);
  assert.equal(r.attachments?.[0].id, f.id);
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0][1], true);
  assert.ok(!JSON.stringify(r.history).includes(f.data));
  assert.equal(t.saved.length, 0);
});
test("consulta no novo contexto não prepara escrita herdada do assunto anterior", async () => {
  const t = fixture(
    [
      reply([{ name: "createClienteNovo", args: { nome: "Anterior" } }]),
      reply(undefined, "Aqui estão as pendências."),
    ],
    { readOnly: true },
  );
  const r = await runCoreIaAgent("Quais pendências do mês?", user, t.deps);
  assert.equal(t.prepared.length, 0);
  assert.equal(t.saved.length, 0);
  assert.equal(r.pendingActions.length, 0);
  assert.match(JSON.stringify(t.sent), /pedido atual é uma consulta/);
});
test("nega PDF sem permissão e não aceita link inventado pelo modelo", async () => {
  const t = fixture(
    [
      reply([{ name: "gerarRelatorioFinanceiroPdf", args: {} }]),
      reply(
        undefined,
        "Baixe o PDF pronto em https://inventado.test/relatorio.pdf",
      ),
    ],
    { requiredReadTool: "gerarRelatorioFinanceiroPdf", authorized: false },
  );
  const r = await runCoreIaAgent("PDF financeiro", user, t.deps);
  assert.equal(t.readCalls.length, 0);
  assert.ok(!r.attachments?.length);
  assert.doesNotMatch(r.reply, /inventado/);
  assert.match(r.reply, /permissão/);
});
test("repara uma resposta sem arquivo e falha honestamente se o modelo continuar sem gerar", async () => {
  const t = fixture(
    [
      reply(undefined, "O PDF está pronto"),
      reply(undefined, "Baixe o PDF pronto"),
    ],
    { requiredReadTool: "gerarRelatorioProdutosPdf" },
  );
  const r = await runCoreIaAgent("Gere PDF produtos", user, t.deps);
  assert.equal(t.sent.length, 2);
  assert.ok(!r.attachments?.length);
  assert.match(r.reply, /Nenhum arquivo foi anexado/);
});
test("relatório de outro módulo não substitui o pedido atual e arquivo malformado é rejeitado", async () => {
  const wrong = fixture(
    [
      reply([{ name: "gerarRelatorioProdutosPdf", args: {} }]),
      reply(undefined, "PDF pronto"),
    ],
    { requiredReadTool: "gerarRelatorioVendasPdf" },
  );
  assert.ok(
    !(await runCoreIaAgent("PDF vendas", user, wrong.deps)).attachments?.length,
  );
  assert.equal(wrong.readCalls.length, 0);
  const broken = fixture(
    [
      reply([{ name: "gerarRelatorioVendasPdf", args: {} }]),
      reply(undefined, "PDF pronto"),
    ],
    {
      requiredReadTool: "gerarRelatorioVendasPdf",
      response: { attachment: { ...file(), size: 99999 } },
    },
  );
  assert.ok(
    !(await runCoreIaAgent("PDF vendas", user, broken.deps)).attachments
      ?.length,
  );
});
test("suporta três PDFs no mesmo pedido e limita arquivos por resposta", async () => {
  const names = [
    "gerarRelatorioProdutosPdf",
    "gerarRelatorioVendasPdf",
    "gerarRelatorioFinanceiroPdf",
  ];
  const t = fixture([
    reply([
      ...names.map((name) => ({ name, args: {} })),
      { name: names[0], args: { busca: "outro" } },
    ]),
  ]);
  const r = await runCoreIaAgent(
    "PDF de produtos vendas financeiro",
    user,
    t.deps,
  );
  assert.equal(r.attachments?.length, 3);
  assert.equal(t.readCalls.length, 3);
});
test("uma ferramenta de consulta comum não pode fabricar anexos", async () => {
  const f = file();
  const t = fixture(
    [
      reply([{ name: "getProdutosSistema", args: {} }]),
      reply(undefined, "Consulta concluída"),
    ],
    { response: { attachment: f } },
  );
  const r = await runCoreIaAgent("Consultar produtos", user, t.deps);
  assert.ok(!r.attachments?.length);
  assert.ok(!JSON.stringify(t.sent).includes(f.data));
});
test("novas ferramentas mantêm as permissões das áreas e preferem a consulta de pendências", async () => {
  assert.equal(requiredToolPermission("consultarPendenciasFinanceiras"), 3);
  assert.equal(requiredToolPermission("gerarRelatorioProdutosPdf"), 4);
  assert.equal(requiredToolPermission("gerarRelatorioVendasPdf"), 3);
  assert.equal(requiredToolPermission("getCapacidadesCoreIa"), 1);
  const t = fixture(
    [
      reply([{ name: "consultarPendenciasFinanceiras", args: {} }]),
      reply(undefined, "Resumo consultado"),
    ],
    {
      initialReadTool: "consultarPendenciasFinanceiras",
      response: { totais: { aPagar: "R$ 100,00" } },
    },
  );
  await runCoreIaAgent("Pendências do mês", user, t.deps);
  assert.equal(t.sent[0][1], true);
  assert.equal(t.readCalls[0][0], "consultarPendenciasFinanceiras");
});

test("pedido múltiplo funciona mesmo quando o modelo chama uma ferramenta por rodada", async () => {
  const names = [
    "gerarRelatorioProdutosPdf",
    "gerarRelatorioVendasPdf",
    "gerarRelatorioFinanceiroPdf",
  ];
  const t = fixture(
    names.map((name) => reply([{ name, args: {} }])),
    { requiredReadTools: names },
  );
  const r = await runCoreIaAgent("Gere os três PDFs", user, t.deps);
  assert.equal(r.attachments?.length, 3);
  assert.deepEqual(
    t.readCalls.map((c) => c[0]),
    names,
  );
  assert.equal(t.sent[1][1], names[1]);
  assert.ok(!JSON.stringify(t.sent).includes(r.attachments![0].data));
});
test("falha em um PDF de um pedido múltiplo informa entrega parcial", async () => {
  const names = ["gerarRelatorioProdutosPdf", "gerarRelatorioVendasPdf"];
  const t = fixture(
    [
      reply([{ name: names[0], args: {} }]),
      reply(undefined, "Todos os PDFs foram anexados."),
    ],
    { requiredReadTools: names },
  );
  const r = await runCoreIaAgent("Gere produtos e vendas PDF", user, t.deps);
  assert.equal(r.attachments?.length, 1);
  assert.match(r.reply, /Alguns relatórios não foram gerados/);
});

test("recupera resposta vazia após buscar produto sem repetir consultas ou sugerir cadastro", async () => {
  const t = fixture([
    reply([{ name: "getProdutosSistema", args: { product: "ssd de 240gb" } }]),
    reply(undefined, ""),
  ], {
    readOnly: true,
    response: { produtos: [{ nome: "ssd de 240 gb", preco: "245.90", estoque: "0" }], encontrado: true },
  });
  const r = await runCoreIaAgent("ssd de 240gb", user, t.deps);
  assert.match(r.reply, /ssd de 240 gb/);
  assert.match(r.reply, /245,90/);
  assert.equal(t.readCalls.length, 1);
  assert.equal(t.sent.length, 2);
  assert.equal(t.saved.length, 0);
  assert.equal(t.prepared.length, 0);
  assert.equal(r.pendingActions.length, 0);
});

test("recuperação de resposta vazia é limitada a uma tentativa", async () => {
  const t = fixture([reply(undefined, ""), reply(undefined, "")], { readOnly: true });
  const r = await runCoreIaAgent("ssd 240gb", user, t.deps);
  assert.equal(t.sent.length, 2);
  assert.match(r.reply, /Não consegui concluir/);
  assert.equal(t.saved.length, 0);
});

test("não declara produto inexistente sem consultar e usa resultado real quando o modelo contradiz o catálogo", async () => {
  const t = fixture([
    reply(undefined, 'Não encontrei o produto "ssd 240gb".'),
    reply([{ name: "getProdutosSistema", args: { product: "ssd 240gb" } }]),
    reply(undefined, "Não encontrei o produto no catálogo."),
  ], { readOnly: true, response: { produtos: [{ nome: "ssd de 240 gb", preco: "245.9", estoque: "0", codigo: "SSD-240" }] } });
  const r = await runCoreIaAgent("ssd 240gb", user, t.deps);
  assert.equal(t.sent[1][1], "getProdutosSistema");
  assert.equal(t.readCalls.length, 1);
  assert.match(r.reply, /ssd de 240 gb/);
  assert.match(r.reply, /245,90/);
  assert.match(r.reply, /Estoque: 0/);
  assert.doesNotMatch(r.reply, /Não encontrei|cadastr/);
  assert.equal(t.saved.length, 0);
});

test("busca incompleta não vira afirmação de inexistência", async () => {
  const t = fixture([
    reply([{ name: "getProdutosSistema", args: { product: "ssd" } }]),
    reply(undefined, "Não encontrei o produto."),
  ], { readOnly: true, response: { produtos: [], buscaIncompleta: true } });
  const r = await runCoreIaAgent("ssd", user, t.deps);
  assert.match(r.reply, /refinar a busca/);
  assert.doesNotMatch(r.reply, /Não encontrei/);
});
