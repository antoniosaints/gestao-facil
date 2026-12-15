/** Opt-in local integration QA. Uses only disposable, tagged financial fixtures. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { prisma } from "../app/utils/prisma";
import { JwtUtil } from "../app/utils/jwt";
import { generateApiToken } from "../app/services/api/policy";
import { endOfMonth, financialDateKey, format, startOfMonth, subMonths } from "../app/helpers/financialDate";

const tag = `api-dre-qa-${randomUUID()}`;
const owners: { id: number; nome: string; email: string }[] = [];
const report: Record<string, unknown> = { syntheticOnly: true };
let stage = "startup";

async function createAccount(suffix: string) {
  const nome = `${tag}-${suffix}`, email = `${nome}@example.invalid`;
  const account = await prisma.contas.create({ data: {
    nome, email, nomeFantasia: "Empresa DRE QA", valor: 0, data: new Date(),
    asaasCustomerId: tag, status: "ATIVO", vencimento: new Date(Date.now() + 60 * 86400000),
  } });
  owners.push({ id: account.id, nome, email });
  return account.id;
}

async function cleanup() {
  for (const owner of [...owners].reverse()) {
    const row = await prisma.contas.findUniqueOrThrow({ where: { id: owner.id } });
    assert.equal(row.nome, owner.nome);
    assert.equal(row.email, owner.email);
    assert.equal(row.asaasCustomerId, tag);
    const where = { contaId: owner.id };
    await prisma.$transaction(async tx => {
      await tx.apiToken.deleteMany({ where });
      await tx.lancamentoFinanceiro.deleteMany({ where });
      await tx.categoriaFinanceiro.deleteMany({ where });
      await tx.contasFinanceiro.deleteMany({ where });
      await tx.moduloOnConta.deleteMany({ where });
      await tx.parametrosConta.deleteMany({ where });
      await tx.usuarios.deleteMany({ where });
      await tx.contas.delete({ where: { id: owner.id } });
    }, { timeout: 30000 });
    assert.equal(await prisma.contas.count({ where: { id: owner.id } }), 0);
  }
  report.cleanupComplete = true;
}

async function main() {
  assert.equal(process.env.API_DRE_QA, "1", "Opt-in: API_DRE_QA=1 npm run test:api:dre:live");
  const origin = new URL(process.env.API_DRE_QA_ORIGIN || "http://127.0.0.1:3000");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname), "QA requires a local API");
  const output = mkdtempSync(join(tmpdir(), "api-dre-pdfs-"));
  report.output = output;
  const now = new Date(), inicio = startOfMonth(now), fim = endOfMonth(now);
  const anterior = subMonths(inicio, 1);
  const period = `inicio=${financialDateKey(inicio)}&fim=${financialDateKey(fim)}`;
  stage = "fixtures";
  const contaId = await createAccount("principal");
  const foreignId = await createAccount("outra-conta");
  await prisma.parametrosConta.create({ data: {
    contaId, eventoVendaConcluida: false, eventoEstoqueBaixo: false, eventoProdutoAlterado: false,
    eventoSangria: false, whatsappNotificacoesAtivo: false, financeiroVencimentosNotificacoesAtivo: false,
  } });
  const user = await prisma.usuarios.create({ data: {
    contaId, nome: "Operador DRE QA", email: owners[0].email, senha: "!DISABLED-QA-NO-LOGIN",
    permissao: "admin", status: "ATIVO", pushReceiver: false, emailReceiver: false,
  } });
  const module = await prisma.modulosAdicionais.findUniqueOrThrow({ where: { codigo: "api" } });
  await prisma.moduloOnConta.create({ data: { contaId, moduloId: module.id, valorAdicional: 0, status: "ATIVO" } });
  const credential = generateApiToken();
  await prisma.apiToken.create({ data: {
    contaId, criadoPorId: user.id, nome: tag, hash: credential.hash, prefixo: credential.prefixo,
    permissoes: ["financeiro:ler"], expiraEm: new Date(Date.now() + 3600000),
  } });
  const normal = await prisma.contasFinanceiro.create({ data: { contaId, nome: "Conta operacional QA" } });
  const ignored = await prisma.contasFinanceiro.create({ data: { contaId, nome: "Conta ignorada QA", ignorarNosCalculos: true } });
  const receipt = await prisma.categoriaFinanceiro.create({ data: { contaId, nome: "Receitas QA" } });
  const expense = await prisma.categoriaFinanceiro.create({ data: { contaId, nome: "Despesas QA" } });
  const excluded = await prisma.categoriaFinanceiro.create({ data: { contaId, nome: "EXCLUIR QA" } });
  const foreignCategory = await prisma.categoriaFinanceiro.create({ data: { contaId: foreignId, nome: "OUTRA CONTA QA" } });
  type Entry = {
    valor: number; categoriaId?: number; contaId?: number; tipo?: "RECEITA" | "DESPESA";
    ignorado?: boolean; parcelaIgnorada?: boolean; origemSistema?: "MANUAL" | "CARTAO" | "CAIXINHA";
    conta?: number | null; contaParcela?: number | null; vencimento?: Date; pago?: boolean;
  };
  async function entry(input: Entry) {
    await prisma.lancamentoFinanceiro.create({ data: {
      contaId: input.contaId ?? contaId, descricao: tag, categoriaId: input.categoriaId ?? receipt.id,
      tipo: input.tipo ?? "RECEITA", formaPagamento: "PIX", status: input.pago ? "PAGO" : "PENDENTE",
      valorTotal: input.valor, valorBruto: input.valor, dataLancamento: anterior,
      contasFinanceiroId: input.conta === undefined ? normal.id : input.conta,
      ignorado: input.ignorado ?? false, origemSistema: input.origemSistema ?? "MANUAL",
      parcelas: { create: {
        numero: 1, valor: input.valor, vencimento: input.vencimento ?? inicio,
        contaFinanceira: input.contaParcela ?? null, ignorado: input.parcelaIgnorada ?? false,
        pago: input.pago ?? false, valorPago: input.pago ? input.valor : null,
      } },
    } });
  }
  await entry({ valor: 1000 });
  await entry({ valor: 250, tipo: "DESPESA", categoriaId: expense.id, vencimento: fim, pago: true });
  await entry({ valor: 40, conta: ignored.id, contaParcela: normal.id });
  await entry({ valor: 10, conta: null });
  await entry({ valor: 100000, ignorado: true, categoriaId: excluded.id });
  await entry({ valor: 50000, parcelaIgnorada: true, categoriaId: excluded.id });
  await entry({ valor: 70000, conta: ignored.id, categoriaId: excluded.id });
  await entry({ valor: 20, contaParcela: ignored.id, categoriaId: excluded.id });
  await entry({ valor: 40000, origemSistema: "CARTAO", categoriaId: excluded.id });
  await entry({ valor: 30000, origemSistema: "CAIXINHA", categoriaId: excluded.id });
  await entry({ valor: 500, vencimento: anterior });
  await entry({ valor: 777, contaId: foreignId, conta: null, categoriaId: foreignCategory.id });

  const tokenHeaders = { Authorization: `Bearer ${credential.token}` };
  const erpHeaders = { Authorization: `Bearer ${JwtUtil.encode({ id: user.id, contaId, email: user.email, permissao: "admin", tv: 0 })}` };
  const get = (path: string, headers = tokenHeaders) => fetch(new URL(path, origin), { headers, signal: AbortSignal.timeout(30000) });
  const text = (file: string) => execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).replace(/Emitido em[^\n]+/g, "Emitido em [data]");
  async function pdf(path: string, filename: string, headers = tokenHeaders) {
    const res = await get(path, headers);
    assert.equal(res.status, 200, `${filename}: HTTP ${res.status}`);
    assert.match(res.headers.get("content-type")!, /application\/pdf/);
    assert.match(res.headers.get("content-disposition")!, /attachment/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    const file = join(output, filename);
    writeFileSync(file, bytes);
    return text(file);
  }
  stage = "totals";
  const dataResponse = await get(`/api/lancamentos/relatorios/dre?${period}`, erpHeaders);
  assert.equal(dataResponse.status, 200);
  const totals = await dataResponse.json() as { totalReceitas: string; totalDespesas: string; lucro: string };
  assert.equal(Number(totals.totalReceitas), 1050);
  assert.equal(Number(totals.totalDespesas), 250);
  assert.equal(Number(totals.lucro), 800);
  report.totals = { receitas: 1050, despesas: 250, lucro: 800 };
  stage = "standard-pdfs";
  const standardTexts: Record<number, string> = {};
  for (const modelo of [1, 2]) {
    const erp = await pdf(`/api/lancamentos/relatorios/dre-pdf${modelo === 2 ? "-2" : ""}?${period}`, `erp-modelo-${modelo}.pdf`, erpHeaders);
    const api = await pdf(`/api/integracao/v1/financeiro/dre?modelo=${modelo}&${period}`, `api-modelo-${modelo}.pdf`);
    assert.equal(api, erp, `API model ${modelo} must match the ERP exactly`);
    standardTexts[modelo] = api;
    assert.ok(api.includes(`Modelo 0${modelo}`));
    assert.match(api, /1\.050[.,]00/);
    assert.match(api, /250[.,]00/);
    assert.match(api, /800[.,]00/);
    assert.ok(!api.includes("EXCLUIR QA") && !api.includes("OUTRA CONTA QA"));
    const current = await pdf(`/api/integracao/v1/financeiro/dre?modelo=${modelo}`, `mes-vigente-modelo-${modelo}.pdf`);
    assert.equal(current, api, "omitted period must match the full current Brasília month");
    const customPeriod = `inicio=${financialDateKey(anterior)}&fim=${financialDateKey(endOfMonth(anterior))}`;
    const previous = await pdf(`/api/integracao/v1/financeiro/dre?modelo=${modelo}&${customPeriod}`, `periodo-modelo-${modelo}.pdf`);
    assert.match(previous, /500[.,]00/);
    assert.ok(previous.includes(`Período: ${format(anterior, "dd/MM/yyyy")} a ${format(endOfMonth(anterior), "dd/MM/yyyy")}`));
    assert.doesNotMatch(previous, /1\.050[.,]00/);
  }
  stage = "authorization";
  assert.equal((await fetch(new URL("/api/integracao/v1/financeiro/dre", origin))).status, 401);
  const denied = generateApiToken();
  await prisma.apiToken.create({ data: {
    contaId, criadoPorId: user.id, nome: `${tag}-sem-permissao`, hash: denied.hash, prefixo: denied.prefixo,
    permissoes: ["produtos:ler"], expiraEm: new Date(Date.now() + 3600000),
  } });
  assert.equal((await get("/api/integracao/v1/financeiro/dre", { Authorization: `Bearer ${denied.token}` })).status, 403);
  for (const query of ["modelo=3", "inicio=2026-12-01", `contaId=${foreignId}`, "inicio=2026-02-30&fim=2026-03-01"])
    assert.equal((await get(`/api/integracao/v1/financeiro/dre?${query}`)).status, 422);
  report.checks = ["erp-api-models-identical", "current-month-default", "custom-period", "ignored-records-excluded", "effective-account", "tenant-isolation", "authentication-and-scope"];
  if (process.env.API_DRE_QA_INCLUDE_CHAT === "1") {
    stage = "chat-standard-pdfs";
    const chatModule = await prisma.modulosAdicionais.findUniqueOrThrow({ where: { codigo: "core-ia" } });
    await prisma.moduloOnConta.create({ data: { contaId, moduloId: chatModule.id, status: "ATIVO", valorAdicional: 0 } });
    const { systemFunctionsRelatoriosIA } = await import("../app/external/gemini/tools/relatorios");
    const { runCoreIaAgent } = await import("../app/services/ia/coreIaAgent");
    const { CoreIaActions } = await import("../app/services/ia/coreIaActions");
    const { resolveCoreIaContext, applyCoreIaReadContext } = await import("../app/services/ia/coreIaIntent");
    const { coreIaAccess } = await import("../app/services/ia/coreIaAccess");
    const { hasPermission } = await import("../app/helpers/userPermission");
    const request = { contaId, userId: user.id, email: user.email, permissao: "admin", contaStatus: "ATIVO" };
    const actions = new CoreIaActions({
      put: async () => assert.fail("DRE cannot propose writes"), get: async () => null,
      claim: async () => assert.fail("DRE cannot execute writes"),
    }, async () => assert.fail("DRE cannot execute writes"));
    let readCalls = 0;
    async function chat(prompt: string, history: any[] = []) {
      const context = resolveCoreIaContext(prompt, history, now);
      assert.equal(context.reportTool, "gerarRelatorioFinanceiroPdf");
      let round = 0;
      const providerHistory: unknown[] = [];
      const result = await runCoreIaAgent(prompt, request, {
        chat: {
          sendMessage: async (message) => {
            providerHistory.push(message);
            return { response: {
              functionCalls: () => round++ === 0 ? [{ name: "gerarRelatorioFinanceiroPdf", args: { modelo: 2, regime: "CAIXA" } }] : undefined,
              text: () => "Consulta finalizada.",
            } };
          },
          getHistory: async () => history,
        },
        actions, authorize: hasPermission,
        authorizeTool: (user, name, args) => coreIaAccess.assert(user, name, applyCoreIaReadContext(name, args, context)),
        prepare: async () => assert.fail("DRE cannot prepare writes"),
        read: async (name, args, user) => {
          readCalls++;
          const filters = applyCoreIaReadContext(name, args, context);
          return systemFunctionsRelatoriosIA.gerarRelatorioFinanceiroPdf(filters, user);
        },
        readOnly: true, knownTools: new Set(["gerarRelatorioFinanceiroPdf"]), requiredReadTool: context.reportTool,
      });
      assert.equal(result.pendingActions.length, 0);
      if (result.attachments?.[0]) {
        const file = result.attachments[0];
        assert.ok(!JSON.stringify(result.history).includes(file.data));
        assert.ok(!JSON.stringify(providerHistory).includes(file.data));
      }
      return result;
    }
    const first = await chat(`Gere o DRE modelo 01 de ${financialDateKey(inicio)} a ${financialDateKey(fim)} em PDF`);
    const second = await chat("Agora o modelo 02 em PDF", first.history);
    const defaultMonth = await chat("Gere o DRE em PDF");
    for (const [modelo, result] of [[1, first], [2, second], [1, defaultMonth]] as const) {
      assert.equal(result.attachments?.length, 1);
      const file = result.attachments![0];
      assert.match(file.title, new RegExp(`Modelo 0${modelo}`));
      const path = join(output, `chat-${file.name}`);
      writeFileSync(path, Buffer.from(file.data, "base64"));
      assert.equal(text(path), standardTexts[modelo], `Chat model ${modelo} must match the ERP and token API`);
    }
    const custom = await chat(`Gere o DRE modelo 2 de ${financialDateKey(anterior)} a ${financialDateKey(endOfMonth(anterior))} em PDF`);
    assert.equal(custom.attachments?.length, 1);
    const customFile = join(output, "chat-periodo-modelo-2.pdf");
    writeFileSync(customFile, Buffer.from(custom.attachments![0].data, "base64"));
    assert.equal(text(customFile), text(join(output, "periodo-modelo-2.pdf")));
    const incompatible = await chat("Gere o DRE modelo 2 deste mês em regime caixa em PDF");
    assert.ok(!incompatible.attachments?.length);
    const beforeDenial = readCalls;
    await prisma.usuarios.update({ where: { id: user.id }, data: { permissao: "vendedor" } });
    const deniedChat = await chat("Gere o DRE modelo 2 em PDF");
    assert.ok(!deniedChat.attachments?.length);
    assert.equal(readCalls, beforeDenial);
    (report.checks as string[]).push("chat-models-match-erp-and-api", "chat-model-and-period-context", "chat-no-binary-in-history", "chat-permission-denied-without-read");
  }
}

void (async () => {
  let failed = false;
  try { await main(); }
  catch (error) {
    failed = true;
    console.error({ stage, error: error instanceof Error ? error.message : "Unknown failure" });
  } finally {
    try { await cleanup(); } catch (error) { failed = true; console.error({ cleanupFailed: true, tag, error: error instanceof Error ? error.message : "Unknown failure" }); }
    await prisma.$disconnect();
    console.log(JSON.stringify(report));
    process.exit(failed ? 1 : 0);
  }
})();
