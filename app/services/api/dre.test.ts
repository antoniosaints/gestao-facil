import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { createApiAuthentication, requireApiScope } from "../../middlewares/apiToken";
import { financialDateKey } from "../../helpers/financialDate";
import { createApiDreExport, resolveApiDreQuery } from "./dre";
import { tokenHash, type TokenRecord } from "./policy";

test("DRE defaults to the full current Brasília month, including year and leap-day boundaries", () => {
  for (const [now, first, last] of [
    ["2026-12-01T01:00:00Z", "2026-11-01", "2026-11-30"],
    ["2027-01-01T02:59:59Z", "2026-12-01", "2026-12-31"],
    ["2027-01-01T03:00:00Z", "2027-01-01", "2027-01-31"],
    ["2028-02-15T12:00:00Z", "2028-02-01", "2028-02-29"],
  ]) {
    const result = resolveApiDreQuery({}, new Date(now));
    assert.equal(result.modelo, 1);
    assert.equal(result.periodo.inicio.toISOString(), `${first}T03:00:00.000Z`);
    assert.equal(financialDateKey(result.periodo.fim), last);
    assert.equal(result.periodo.fim.getTime() + 1 - result.periodo.inicio.getTime(), Number(last.slice(-2)) * 86400000);
  }
});

test("DRE accepts both standard model names and inclusive civil dates", () => {
  for (const modelo of ["1", "01", "2", "02"]) {
    const result = resolveApiDreQuery({ modelo, inicio: "2026-12-15", fim: "2027-01-08" });
    assert.equal(result.modelo, Number(modelo));
    assert.equal(result.periodo.inicio.toISOString(), "2026-12-15T03:00:00.000Z");
    assert.equal(result.periodo.fim.toISOString(), "2027-01-09T02:59:59.999Z");
  }
  const day = resolveApiDreQuery({ inicio: "2026-12-15", fim: "2026-12-15" });
  assert.equal(day.periodo.fim.getTime() - day.periodo.inicio.getTime(), 86400000 - 1);
});

test("DRE HTTP export enforces authentication, scope, tenant isolation, models and dates", async () => {
  const secret = `gf_${"a".repeat(64)}`;
  const record: TokenRecord = {
    id: "dre-test-token", contaId: 17, criadoPorId: 42, permissoes: ["financeiro:ler"],
    inicioEm: new Date(0), expiraEm: new Date("2100-01-01"), revogadoEm: null,
    Conta: { status: "ATIVO" }, CriadoPor: { contaId: 17, status: "ATIVO", permissao: "admin", email: "dre-qa@example.invalid" },
  };
  let active = true;
  const calls: { contaId: number; modelo: number; inicio: string; fim: string }[] = [];
  const exporters = Object.fromEntries([1, 2].map(modelo => [modelo, async (contaId: number, periodo: { inicio: Date; fim: Date }, res: express.Response) => {
    calls.push({ contaId, modelo, inicio: financialDateKey(periodo.inicio), fim: financialDateKey(periodo.fim) });
    res.type("application/pdf").attachment(`dre-modelo-${modelo}.pdf`).send(`%PDF-1.7\nmodelo ${modelo}`);
  }])) as Parameters<typeof createApiDreExport>[0];
  const app = express();
  app.use(createApiAuthentication({
    findToken: async hash => hash === tokenHash(secret) ? record : null,
    activeModule: async () => active, touch: async () => {},
  }));
  app.get("/financeiro/dre", requireApiScope("financeiro:ler"), createApiDreExport(exporters, () => new Date("2026-12-15T15:00:00Z")));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/financeiro/dre`;
    const headers = { Authorization: `Bearer ${secret}` };
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { Authorization: `Bearer gf_${"b".repeat(64)}` } })).status, 401);
    record.permissoes = ["financeiro:saldo"];
    assert.equal((await fetch(url, { headers })).status, 403);
    record.permissoes = ["financeiro:ler"];
    active = false;
    assert.equal((await fetch(url, { headers })).status, 403);
    active = true;
    record.revogadoEm = new Date();
    assert.equal((await fetch(url, { headers })).status, 401);
    record.revogadoEm = null;
    for (const query of [
      "modelo=3", "modelo=", "modelo=1&modelo=2", "inicio=2026-12-01", "fim=2026-12-31",
      "inicio=2026-02-30&fim=2026-03-01", "inicio=2026-12-31&fim=2026-12-01",
      "inicio=2026-12-01T00:00:00Z&fim=2026-12-31", "contaId=99", "clienteId=99",
    ]) assert.equal((await fetch(`${url}?${query}`, { headers })).status, 422, query);
    assert.equal(calls.length, 0, "rejected requests must not generate PDFs");
    for (const modelo of ["1", "2", "01", "02"]) {
      const res = await fetch(`${url}?modelo=${modelo}&inicio=2026-11-01&fim=2026-11-30`, { headers });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type")!, /application\/pdf/);
      assert.match(res.headers.get("content-disposition")!, /attachment/);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.match(await res.text(), /^%PDF-/);
      assert.deepEqual(calls.at(-1), { contaId: 17, modelo: Number(modelo), inicio: "2026-11-01", fim: "2026-11-30" });
    }
    assert.equal((await fetch(url, { headers })).status, 200);
    assert.deepEqual(calls.at(-1), { contaId: 17, modelo: 1, inicio: "2026-12-01", fim: "2026-12-31" });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
