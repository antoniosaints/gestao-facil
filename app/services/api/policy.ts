import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

export const API_SCOPES = ["produtos:ler", "produtos:criar", "produtos:editar", "produtos:estoque", "vendas:ler", "vendas:criar", "financeiro:ler", "financeiro:criar", "financeiro:saldo", "financeiro:efetivar", "financeiro:estornar", "servicos:ler", "servicos:criar", "servicos:editar", "ordens-servico:ler", "ordens-servico:criar", "ordens-servico:editar", "ordens-servico:efetivar", "ordens-servico:estornar"] as const;
export type ApiScope = typeof API_SCOPES[number];
export const API_SCOPE_LABELS: Record<ApiScope, string> = {
  "produtos:ler": "Consultar produtos",
  "produtos:criar": "Criar produtos",
  "produtos:editar": "Editar e desativar produtos",
  "produtos:estoque": "Repor e descartar estoque",
  "vendas:ler": "Consultar vendas",
  "vendas:criar": "Criar vendas",
  "financeiro:ler": "Consultar lançamentos",
  "financeiro:criar": "Registrar receitas e despesas",
  "financeiro:saldo": "Consultar saldo e previsão",
  "financeiro:efetivar": "Efetivar parcelas de receitas e despesas",
  "financeiro:estornar": "Estornar pagamentos de parcelas",
  "servicos:ler": "Consultar cadastro de serviços",
  "servicos:criar": "Cadastrar serviços",
  "servicos:editar": "Editar e desativar serviços",
  "ordens-servico:ler": "Consultar ordens de serviço",
  "ordens-servico:criar": "Criar ordens de serviço",
  "ordens-servico:editar": "Editar ordens de serviço",
  "ordens-servico:efetivar": "Faturar ordens de serviço e registrar receita",
  "ordens-servico:estornar": "Estornar faturamento de ordens de serviço",
};

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export const createTokenSchema = z.object({
  nome: z.string().trim().min(2).max(100),
  permissoes: z.array(z.enum(API_SCOPES)).min(1).max(API_SCOPES.length).transform(value => [...new Set(value)]),
  inicioEm: z.string().datetime({ offset: true }).optional(),
  expiraEm: z.string().datetime({ offset: true }),
}).strict().superRefine((data, ctx) => {
  const inicio = data.inicioEm ? Date.parse(data.inicioEm) : Date.now();
  if (Date.parse(data.expiraEm) <= Math.max(inicio, Date.now())) {
    ctx.addIssue({ code: "custom", path: ["expiraEm"], message: "A validade deve terminar após o início e no futuro." });
  }
});

export const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");
export function generateApiToken() {
  const token = `gf_${randomBytes(32).toString("hex")}`;
  return { token, hash: tokenHash(token), prefixo: token.slice(0, 16) };
}
export function readBearer(header?: string): string {
  const match = /^Bearer (gf_[a-f0-9]{64})$/i.exec(header || "");
  if (!match) throw new ApiError(401, "invalid_api_token", "Informe um token de API válido no cabeçalho Authorization: Bearer.");
  return match[1];
}

export interface TokenRecord {
  id: string; contaId: number; criadoPorId: number; permissoes: unknown;
  inicioEm: Date; expiraEm: Date; revogadoEm: Date | null;
  Conta: { status: string };
  CriadoPor: { contaId: number; status: string; permissao: string; email: string };
}
export function assertApiToken(record: TokenRecord | null, now = new Date()) {
  if (!record || record.revogadoEm || record.inicioEm > now || record.expiraEm <= now) {
    throw new ApiError(401, "invalid_api_token", "Token inválido, fora da validade ou revogado.");
  }
  if (record.Conta.status !== "ATIVO" || record.CriadoPor.status !== "ATIVO" || record.CriadoPor.contaId !== record.contaId || !["root", "admin"].includes(record.CriadoPor.permissao)) {
    throw new ApiError(403, "api_access_forbidden", "A conta ou o administrador responsável pelo token não possui acesso ativo.");
  }
  return record;
}
export function assertScope(record: Pick<TokenRecord, "permissoes">, scope: ApiScope) {
  if (!Array.isArray(record.permissoes) || !record.permissoes.includes(scope)) {
    throw new ApiError(403, "insufficient_scope", `O token precisa da permissão ${scope}.`);
  }
}

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
}).strict();
export const entityId = z.coerce.number().int().positive().max(2147483647);
export const idempotencyKey = z.string().min(1).max(100).regex(/^[a-zA-Z0-9._:-]+$/);
export function productOperationKey(tokenId: string, key: string) {
  const hash = tokenHash(`api:produto:${tokenId}:${key}`);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
