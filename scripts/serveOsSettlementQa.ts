import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { PrismaClient } from "../generated/client";

async function main() {
  assert.equal(process.env.OS_FATURAMENTO_QA_UI, "1", "Opt-in: OS_FATURAMENTO_QA_UI=1");
  const name = `codex_os_ui_qa_${randomUUID().replace(/-/g, "")}`;
  assert.match(name, /^codex_os_ui_qa_[a-f0-9]{32}$/);
  const originalUrl = process.env.DATABASE_URL!;
  const qaUrl = new URL(originalUrl); qaUrl.pathname = `/${name}`;
  const control = new PrismaClient({ datasourceUrl: originalUrl });
  const secret = randomBytes(24).toString("hex");
  const controlFile = "/tmp/os-settlement-ui-qa-control.json";
  const output = resolve("../output/os-faturamento-ui"); mkdirSync(output, { recursive: true });
  let created = false, finishing = false;
  let db: PrismaClient | undefined, server: import("node:http").Server | undefined;
  let snapshot: (() => Promise<any>) | undefined;
  const traffic: any[] = [];
  async function finish(validate = true) {
    if (finishing) return;
    finishing = true;
    let failure: unknown;
    try {
      const state = snapshot ? await snapshot() : null;
      if (validate) {
        assert.equal(state.ordens.length, 4);
        assert.ok(state.ordens.every((o: any) => o.status === "FATURADA" && o.lancamentos.length === 1));
        assert.equal(traffic.filter(t => t.method === "POST").length, 3);
        assert.ok(traffic.filter(t => t.method === "POST").every(t => t.status === 200 && t.payload.conta === null && t.payload.categoria === null && t.payload.lancamentoManual === true));
        for (const ordem of state.ordens) {
          const f = ordem.lancamentos[0];
          assert.equal(f.categoriaId, state.padroes.categoria.id);
          assert.equal(f.contasFinanceiroId, state.padroes.conta.id);
          assert.equal(Number(f.valorTotal), ordem.valorEsperado);
          assert.ok(f.parcelas.every((p: any) => p.pago && p.contaFinanceira === state.padroes.conta.id));
        }
        assert.equal(state.ordens.find((o: any) => o.jaFaturada).lancamentos[0].id, state.lancamentoExistenteId);
      }
      writeFileSync(resolve(output, "verification.json"), JSON.stringify({ syntheticOnly: true, isolatedDatabase: true, validated: validate, state, traffic }, null, 2));
    } catch (error) { failure = error; console.error(error); }
    finally {
      if (server) await new Promise<void>(done => server!.close(() => done()));
      if (db) await db.$disconnect();
      if (created) await control.$executeRawUnsafe(`DROP DATABASE \`${name}\``);
      await control.$disconnect();
      try { unlinkSync(controlFile) } catch {}
      writeFileSync(resolve(output, "cleanup.json"), JSON.stringify({ syntheticOnly: true, cleanupComplete: created, verified: validate && !failure }, null, 2));
      console.log("OS_SETTLEMENT_UI_QA_CLEANUP_COMPLETE");
      process.exit(failure ? 1 : 0);
    }
  }
  try {
    await control.$executeRawUnsafe(`CREATE DATABASE \`${name}\``); created = true;
    await new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, [resolve("node_modules/prisma/build/index.js"), "db", "push", "--skip-generate", "--schema", "prisma/schema.prisma"], { env: { ...process.env, DATABASE_URL: qaUrl.href }, stdio: ["ignore", "pipe", "pipe"] });
      let log = ""; child.stdout.on("data", chunk => { log += chunk }); child.stderr.on("data", chunk => { log += chunk });
      child.on("error", reject); child.on("exit", code => code === 0 ? done() : reject(new Error(log.split(qaUrl.href).join("[QA_DATABASE]"))));
    });
    process.env.DATABASE_URL = qaUrl.href;
    process.env.REQUIRED_JWT = "true";
    db = (await import("../app/utils/prisma")).prisma;
    const { default: express } = await import("express");
    const { authenticateJWT } = await import("../app/middlewares/auth");
    const { getCustomRequest } = await import("../app/helpers/getCustomRequest");
    const { JwtUtil } = await import("../app/utils/jwt");
    const { tableOrdensServico } = await import("../app/controllers/servicos/table_ordens");
    const { efetivarOrdemServico } = await import("../app/controllers/servicos/ordens");
    const { startOfDay, financialDateKey } = await import("../app/helpers/financialDate");
    const date = financialDateKey(new Date());
    const email = `${name}@example.invalid`;
    const tenant = await db.contas.create({ data: { nome: name, email, asaasCustomerId: name, status: "ATIVO", valor: 0, data: new Date() } });
    const contaId = tenant.id;
    const user = await db.usuarios.create({ data: { contaId, nome: "Operador de validação OS", email, senha: "!DISABLED-QA-NO-LOGIN", permissao: "admin", status: "ATIVO", pushReceiver: false, emailReceiver: false } });
    const banco = await db.contasFinanceiro.create({ data: { contaId, nome: "Conta padrão OS QA", saldoInicial: 0 } });
    const categoria = await db.categoriaFinanceiro.create({ data: { contaId, nome: "Receitas de serviços QA" } });
    const cliente = await db.clientesFornecedores.create({ data: { contaId, nome: "Cliente de validação OS" } });
    const servico = await db.servicos.create({ data: { contaId, Uid: "SER_QA", nome: "Serviço de validação", preco: 100, status: true } });
    await db.parametrosConta.create({ data: { contaId, osLancamentoAutomatico: true, osContaFinanceiraId: banco.id, osCategoriaFinanceiraId: categoria.id, whatsappNotificacoesAtivo: false, financeiroVencimentosNotificacoesAtivo: false, eventoVendaConcluida: false, eventoEstoqueBaixo: false } });
    const specs = [
      { uid: "OS_QA_INDIVIDUAL", descricao: "OS QA individual", valor: 350 },
      { uid: "OS_QA_LOTE_A", descricao: "OS QA lote A", valor: 150 },
      { uid: "OS_QA_LOTE_B", descricao: "OS QA lote B", valor: 200 },
      { uid: "OS_QA_JA_FATURADA", descricao: "OS QA já faturada", valor: 75 },
    ];
    const ids: number[] = [];
    for (const spec of specs) {
      const ordem = await db.ordensServico.create({ data: { contaId, Uid: spec.uid, descricao: spec.descricao, garantia: "0", operadorId: user.id, clienteId: cliente.id, data: startOfDay(date), status: spec.valor === 75 ? "FATURADA" : "APROVADA", ItensOrdensServico: { create: { tipo: "SERVICO", servicoId: servico.id, itemName: servico.nome, quantidade: 1, valor: spec.valor } } } });
      ids.push(ordem.id);
    }
    const existente = await db.lancamentoFinanceiro.create({ data: { contaId, Uid: "FIN_QA_EXISTENTE", descricao: "Faturamento OS OS_QA_JA_FATURADA", tipo: "RECEITA", categoriaId: categoria.id, contasFinanceiroId: banco.id, clienteId: cliente.id, valorTotal: 75, valorBruto: 75, formaPagamento: "PIX", status: "PAGO", dataLancamento: startOfDay(date), parcelas: { create: { Uid: "PAR_QA_EXISTENTE", numero: 1, valor: 75, valorPago: 75, vencimento: startOfDay(date), dataPagamento: startOfDay(date), contaFinanceira: banco.id, formaPagamento: "PIX", pago: true } } } });
    snapshot = async () => {
      const ordens = await db!.ordensServico.findMany({ where: { contaId, id: { in: ids } }, orderBy: { id: "asc" } });
      const lancamentos = await db!.lancamentoFinanceiro.findMany({ where: { contaId }, include: { parcelas: true, categoria: { select: { nome: true } }, ContasFinanceiro: { select: { nome: true } } }, orderBy: { id: "asc" } });
      return { padroes: { conta: { id: banco.id, nome: banco.nome }, categoria: { id: categoria.id, nome: categoria.nome } }, lancamentoExistenteId: existente.id, ordens: ordens.map((o, i) => ({ id: o.id, Uid: o.Uid, descricao: o.descricao, status: o.status, valorEsperado: specs[i].valor, jaFaturada: specs[i].valor === 75, lancamentos: lancamentos.filter(l => l.descricao === `Faturamento OS ${o.Uid}`) })) };
    };
    writeFileSync(resolve(output, "before.json"), JSON.stringify(await snapshot(), null, 2));
    const token = JwtUtil.encode({ id: user.id, contaId, email, permissao: "admin", tv: 0 }, 7200);
    const app = express(); app.use(express.json());
    app.get("/qa/context", (_req, res) => { res.json({ token, user: { id: user.id, contaId, nome: user.nome, permissao: "admin", superAdmin: false }, defaults: { banco: banco.nome, categoria: categoria.nome } }) });
    app.post("/qa/finish", (req, res) => { if (req.headers.authorization !== `Qa ${secret}`) return void res.sendStatus(403); res.json({ finishing: true }); setTimeout(() => void finish(), 50) });
    app.use("/api", authenticateJWT, (req, res, next) => {
      if (getCustomRequest(req).customData.contaId !== contaId) return void res.sendStatus(403);
      const allowed = req.method === "POST" && /^\/servicos\/ordens\/\d+\/efetivar$/.test(req.path) && ids.slice(0, 3).includes(Number(req.path.split("/")[3]));
      if (req.method !== "GET" && !allowed) return void res.sendStatus(405);
      res.once("finish", () => traffic.push({ method: req.method, path: req.originalUrl, status: res.statusCode, ...(req.method === "POST" ? { payload: req.body } : {}) }));
      next();
    });
    app.get("/api/servicos/lista/ordens/tabela", tableOrdensServico);
    app.post("/api/servicos/ordens/:id/efetivar", efetivarOrdemServico);
    app.get("/api/qa/verificacao", async (_req, res) => { res.json(await snapshot!()) });
    app.use((_req, res) => { res.status(404).json({ message: "Rota fora do cenário de validação." }) });
    server = app.listen(4198, "127.0.0.1", () => { writeFileSync(controlFile, JSON.stringify({ port: 4198, secret }), { mode: 0o600 }); console.log("OS_SETTLEMENT_UI_QA_READY http://127.0.0.1:4198") });
    server.on("error", error => { console.error(error.message); void finish(false) });
    process.on("SIGINT", () => void finish(false)); process.on("SIGTERM", () => void finish(false));
  } catch (error) { console.error(error); await finish(false) }
}
void main();
