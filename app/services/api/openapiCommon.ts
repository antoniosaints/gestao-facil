import { API_SCOPE_LABELS, type ApiScope } from "./policy";

export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
export const decimal = { oneOf: [{ type: "number", minimum: 0 }, { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$" }], description: "Decimal sem agrupamento, com ponto. Valores monetários: até 2 casas; quantidades: até 3." };
export const nullableId = { type: "integer", minimum: 1, nullable: true };
export const id = { name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 }, description: "ID do registro pertencente à conta do token." };
export const key = { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 1, maxLength: 100, pattern: "^[a-zA-Z0-9._:-]+$" }, description: "Chave única por operação e token. Repita a mesma chave e os mesmos dados em uma tentativa posterior. Não reutilize com outros dados." };
export const query = [
  { name: "page", in: "query", schema: { type: "integer", minimum: 1, maximum: 100000, default: 1 } },
  { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
  { name: "search", in: "query", schema: { type: "string", maxLength: 100 }, description: "Busca por nome/SKU em produtos, nome em categorias e código em vendas." },
];
const errorResponses = Object.fromEntries([
  [401, "Token ausente, inválido, revogado, ainda não válido ou expirado."],
  [403, "Permissão insuficiente, conta/administrador inativo ou app API desativado."],
  [404, "Registro não encontrado na conta do token."],
  [409, "Chave de idempotência reutilizada com dados diferentes ou conflito de cadastro."],
  [422, "Campos inválidos. Verifique a mensagem da resposta."],
  [429, "Limite de requisições excedido. Aguarde antes de tentar novamente."],
  [500, "Não foi possível concluir a operação."],
  [503, "Verificação de autenticação temporariamente indisponível."],
].map(([code, description]) => [String(code), { description, content: { "application/json": { schema: ref("Erro") } } }]));
export function operation(summary: string, scope: ApiScope, options: { body?: string; parameters?: unknown[]; description?: string; created?: boolean; idempotent?: boolean; scopes?: ApiScope[] } & ({ result: string; pdf?: false } | { pdf: true; result?: never })) {
  const content = options.pdf
    ? { "application/pdf": { schema: { type: "string", format: "binary" } } }
    : { "application/json": { schema: ref(options.result) } };
  return {
    summary, operationId: summary.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]/g, ""),
    tags: [scope.startsWith("produtos") ? "Produtos" : scope.startsWith("vendas") ? "Vendas" : scope.startsWith("servicos") ? "Serviços" : scope.startsWith("ordens-servico") ? "Ordens de serviço" : "Financeiro"],
    description: `**Permissão necessária:** \`${scope}\` (${API_SCOPE_LABELS[scope]}).\n\n${options.scopes?.length ? `Também exige: ${options.scopes.filter(s => s !== scope).join(", ")}.\n\n` : ""}${options.description || ""}`,
    "x-permissions": options.scopes ?? [scope],
    ...(options.parameters ? { parameters: options.parameters } : {}),
    ...(options.body ? { requestBody: { required: true, content: { "application/json": { schema: ref(options.body) } } } } : {}),
    responses: {
      ...(!options.created || options.idempotent ? { "200": { description: options.idempotent ? "Operação já processada (replay: true)." : "Operação concluída.", content } } : {}),
      ...(options.created ? { "201": { description: "Registro criado.", content } } : {}),
      ...errorResponses,
    },
  };
}
export const envelope = (name: string) => ({ type: "object", required: ["data"], properties: { data: ref(name) } });
export const page = (name: string) => ({ type: "object", required: ["data", "pagination"], properties: {
  data: { type: "array", items: ref(name) }, pagination: { type: "object", required: ["page", "pageSize", "total", "totalPages"], properties: Object.fromEntries(["page", "pageSize", "total", "totalPages"].map(key => [key, { type: "integer" }])) },
} });
