import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { createCoreIaChatHandler } from "./coreIaHttpHandler";
import { runCoreIaAgent } from "./coreIaAgent";
import { CoreIaActions } from "./coreIaActions";
import { CoreIaReportService } from "./coreIaReportService";
import { resolveCoreIaContext, applyCoreIaReadContext } from "./coreIaIntent";
import { reportFixture, reportNow } from "./__fixtures__/coreIaReports";

test("HTTP autentica e entrega pendências/PDF com troca de contexto, sem escrita nem binário no histórico", async () => {
  const fixture = reportFixture(),
    reports = new CoreIaReportService(fixture.db, async (_id, _periodo, modelo) => ({
      buffer: Buffer.from(`%PDF-1.3\nDRE Modelo 0${modelo}`),
      filename: `dre-modelo-${modelo}.pdf`,
    }));
  let authorized = true,
    tool = "",
    args: any;
  const reads: any[] = [];
  const handlers: any = {
    consultarPendenciasFinanceiras: reports.pendencias.bind(reports),
    gerarRelatorioFinanceiroPdf: reports.financeiro.bind(reports),
    gerarRelatorioVendasPdf: reports.vendas.bind(reports),
    gerarRelatorioProdutosPdf: reports.produtos.bind(reports),
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, res, next) => {
    if (req.headers.authorization === "Bearer fixture")
      req.customData = { contaId: 10, userId: 7 };
    next();
  });
  app.post(
    "/chat",
    createCoreIaChatHandler({
      access: async () => true,
      quota: async () => {},
      decide: async () => {
        throw Error("Consulta não pode confirmar cadastro");
      },
      onError: (res, e: any) => res.status(500).json({ message: e.message }),
      chat: async (request, prompt, history) => {
        const context = resolveCoreIaContext(prompt, history, reportNow);
        tool = context.reportTool ?? context.queryTool!;
        args = { inicio: "2020-01-01", fim: "2020-01-02" };
        let round = 0;
        const response = await runCoreIaAgent(prompt, request, {
          chat: {
            sendMessage: async () => ({
              response: {
                functionCalls: () =>
                  round++ === 0 ? [{ name: tool, args }] : undefined,
                text: () => "Consulta concluída.",
              },
            }),
            getHistory: async () => [
              ...history,
              { role: "user", parts: [{ text: prompt }] },
            ],
          },
          actions: new CoreIaActions(
            {
              put: async () => {
                throw Error("Não deveria escrever");
              },
              get: async () => null,
              claim: async () => false,
            },
            async () => ({}),
          ),
          authorize: async () => authorized,
          prepare: async () => {
            throw Error("Não deve preparar escrita");
          },
          readOnly: true,
          knownTools: new Set(Object.keys(handlers)),
          requiredReadTool: context.reportTool,
          initialReadTool: tool,
          read: async (name, input, user) => {
            const filters = applyCoreIaReadContext(name, input, context);
            reads.push({ name, filters });
            return handlers[name](user.contaId, filters, reportNow);
          },
        });
        return { ...response, intent: context };
      },
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as any).port}/chat`;
  async function post(prompt: string, history: any[] = [], auth = true) {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: "Bearer fixture" } : {}),
      },
      body: JSON.stringify({ prompt, history }),
    });
    return { status: r.status, ...((await r.json()) as any) };
  }
  try {
    assert.equal((await post("PDF de vendas", [], false)).status, 401);
    const pending = await post(
      "Quais as despesas pendentes de dezembro de 2026?",
    );
    assert.equal(pending.status, 200);
    assert.equal(reads.at(-1).filters.situacao, "PENDENTES");
    assert.equal(reads.at(-1).filters.tipo, "DESPESA");
    const financial = await post("Gere isso em PDF", pending.data.history);
    assert.equal(financial.data.attachments.length, 1);
    assert.match(financial.data.attachments[0].name, /financeiro-2026-12/);
    assert.ok(
      Buffer.from(financial.data.attachments[0].data, "base64")
        .subarray(0, 5)
        .equals(Buffer.from("%PDF-")),
    );
    assert.ok(
      !JSON.stringify(financial.data.history).includes(
        financial.data.attachments[0].data,
      ),
    );
    const sales = await post("Agora as vendas em PDF", financial.data.history);
    assert.match(sales.data.attachments[0].name, /vendas-2026-12/);
    assert.equal(reads.at(-1).filters.tipo, undefined);
    assert.equal(reads.at(-1).filters.inicio, "2026-12-01");
    const dre1 = await post("Agora o DRE modelo 01 de novembro de 2026 em PDF", sales.data.history);
    assert.equal(dre1.data.attachments.length, 1);
    assert.match(dre1.data.attachments[0].title, /Modelo 01/);
    assert.equal(reads.at(-1).filters.inicio, "2026-11-01");
    const dre2 = await post("Agora o modelo 02 em PDF", dre1.data.history);
    assert.equal(dre2.data.attachments.length, 1);
    assert.match(dre2.data.attachments[0].title, /Modelo 02/);
    assert.equal(reads.at(-1).filters.inicio, "2026-11-01");
    assert.equal(reads.at(-1).filters.modelo, 2);
    assert.equal(dre2.data.pendingActions.length, 0);
    assert.ok(!JSON.stringify(dre2.data.history).includes(dre2.data.attachments[0].data));
    authorized = false;
    const before = reads.length;
    const denied = await post("PDF de produtos");
    assert.equal(reads.length, before);
    assert.ok(!denied.data.attachments?.length);
    const deniedDre = await post("DRE modelo 2 em PDF");
    assert.ok(!deniedDre.data.attachments?.length);
    assert.equal(reads.length, before);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
