import { Router } from "express";
import path from "node:path";
import { Scalar } from "@scalar/express-api-reference";
import { buildOpenApi } from "../../services/api/openapi";

export const routerApiDocs = Router();
const scalarBundle = path.resolve(path.dirname(require.resolve("@scalar/api-reference")), "browser/standalone.js");
routerApiDocs.get("/openapi.json", (_req, res) => { res.json(buildOpenApi()); });
routerApiDocs.get("/scalar.js", (_req, res) => {
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.sendFile(scalarBundle);
});
routerApiDocs.get(["/docs", "/docs/"], Scalar({
  pageTitle: "Gestão Fácil · Documentação da API",
  url: "/api/integracao/openapi.json",
  cdn: "/api/integracao/scalar.js",
  theme: "default",
  hideClientButton: true,
  persistAuth: false,
  telemetry: false,
  proxyUrl: "",
  showDeveloperTools: "never",
  authentication: { preferredSecurityScheme: "ApiToken" },
  agent: { disabled: true },
}));
