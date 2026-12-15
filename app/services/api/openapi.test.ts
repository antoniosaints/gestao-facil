import { test } from "node:test";
import assert from "node:assert/strict";
import SwaggerParser from "@apidevtools/swagger-parser";
import { buildOpenApi } from "./openapi";
import { API_SCOPES } from "./policy";
import { apiProductCreateSchema, apiSaleCreateSchema } from "./schemas";

test("published OpenAPI is valid, uses local URLs, and protects every operation", async () => {
  const spec = buildOpenApi();
  await SwaggerParser.validate(JSON.parse(JSON.stringify(spec)));
  assert.deepEqual(spec.security, [{ ApiToken: [] }]);
  assert.equal(spec.servers[0].url, "/api/integracao/v1");
  const used = new Set<string>();
  for (const path of Object.values(spec.paths)) for (const operation of Object.values(path)) {
    assert.ok("401" in operation.responses);
    assert.ok("403" in operation.responses);
    for (const scope of operation["x-permissions"]) { assert.ok(API_SCOPES.includes(scope)); used.add(scope); }
  }
  assert.deepEqual([...used].sort(), [...API_SCOPES].sort());
});
test("documentation examples pass the same schemas used by the routes", () => {
  const spec = buildOpenApi();
  assert.ok(apiProductCreateSchema.safeParse(spec.components.schemas.NovoProduto.example).success);
  assert.ok(apiSaleCreateSchema.safeParse(spec.components.schemas.NovaVenda.example).success);
});

test("DRE documentation offers the two ERP models as a PDF with optional period", () => {
  const operation = buildOpenApi().paths["/financeiro/dre"].get;
  assert.deepEqual(operation["x-permissions"], ["financeiro:ler"]);
  assert.deepEqual(operation.responses["200"]?.content["application/pdf"]?.schema, { type: "string", format: "binary" });
  const parameters = operation.parameters as { name: string; required?: boolean; schema: any }[];
  assert.equal(parameters.find(p => p.name === "modelo")?.schema.default, "1");
  for (const name of ["inicio", "fim"]) {
    assert.equal(parameters.find(p => p.name === name)?.schema.format, "date");
    assert.notEqual(parameters.find(p => p.name === name)?.required, true);
  }
});
