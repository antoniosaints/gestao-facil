import { Router } from "express";
import { prisma } from "../../utils/prisma";
import { createApiAuthentication, requireApiScope, type ApiRequest } from "../../middlewares/apiToken";
import { contaHasActiveModule } from "../../services/contas/storeModulesService";
import { ApiError, entityId, idempotencyKey, paginationSchema, productOperationKey } from "../../services/api/policy";
import { criarProduto, editarProduto, alterarSituacaoProduto, reporEstoque, descartarEstoque } from "../../modofacil/produtos/service";
import { apiProductCreateSchema } from "../../services/api/schemas";
import { createApiSale } from "../../services/api/sales";
import { sendUpdateTable as updateSales } from "../../hooks/vendas/socket";
import { apiLancamentoQuerySchema } from "../../services/api/schemas";
import { criarLancamentoApi, lancamentoSelect, saldoEPrevisaoApi, serializeLancamento } from "../../services/api/financeiro";
import { routerOperacoesApi } from "./operacoes";
import { lancamentoWhereApi } from "../../services/api/financeiroPolicy";
import { notifyFinanceiroApi, endpoint } from "../../services/api/http";
import { createApiDreExport } from "../../services/api/dre";
import { exportarDrePdfModelo1, exportarDrePdfModelo2 } from "../../controllers/financeiro/relatorios";

import { permissionsForUser } from "../../services/permissions/userAccess";

export const routerPublicApi = Router();
routerPublicApi.use(createApiAuthentication({
  findToken: hash => prisma.apiToken.findUnique({
    where: { hash }, include: { Conta: { select: { status: true } }, CriadoPor: { select: { contaId: true, status: true, permissao: true, email: true } } },
  }),
  activeModule: contaId => contaHasActiveModule(contaId, "api"),
  creatorPermissions: async token => {
    const user = await prisma.usuarios.findFirst({ where: { id: token.criadoPorId, contaId: token.contaId, status: 'ATIVO' }, include: { ...('perfilAcesso' in prisma ? { PerfilAcesso: true as const } : {}) } });
    return user ? permissionsForUser(user) : [];
  },
  touch: id => prisma.apiToken.update({ where: { id }, data: { ultimoUsoEm: new Date() } }),
}));

const productSelect = {
  id: true, produtoBaseId: true, nome: true, nomeVariante: true, descricao: true,
  codigo: true, unidade: true, preco: true, precoCompra: true, estoque: true,
  minimo: true, status: true, controlaEstoque: true, categoria: true,
} as const;
const saleSelect = {
  id: true, Uid: true, clienteId: true, data: true, status: true, valor: true,
  desconto: true, observacoes: true,
} as const;

const account = (req: ApiRequest) => req.apiToken.contaId;
routerPublicApi.get("/financeiro/dre", requireApiScope("financeiro:ler"), createApiDreExport({
  1: exportarDrePdfModelo1,
  2: exportarDrePdfModelo2,
}));

async function product(req: ApiRequest) {
  const id = entityId.parse(req.params.id);
  const row = await prisma.produto.findFirst({ where: { id, contaId: account(req) }, select: productSelect });
  if (!row) throw new ApiError(404, "product_not_found", "Produto não encontrado nesta conta.");
  return row;
}

routerPublicApi.get("/produtos/categorias", requireApiScope("produtos:ler"), endpoint(async (req, res) => {
  const { page, pageSize, search } = paginationSchema.parse(req.query);
  const where = { contaId: account(req), ...(search ? { nome: { contains: search } } : {}) };
  const [data, total] = await Promise.all([
    prisma.produtoCategoria.findMany({ where, select: { id: true, nome: true }, orderBy: { id: "asc" }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.produtoCategoria.count({ where }),
  ]);
  res.json({ data, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
}));
routerPublicApi.get("/produtos", requireApiScope("produtos:ler"), endpoint(async (req, res) => {
  const { page, pageSize, search } = paginationSchema.parse(req.query);
  const where = { contaId: account(req), ...(search ? { OR: [{ nome: { contains: search } }, { codigo: { contains: search } }] } : {}) };
  const [data, total] = await Promise.all([
    prisma.produto.findMany({ where, select: productSelect, orderBy: { id: "asc" }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.produto.count({ where }),
  ]);
  res.json({ data, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
}));
routerPublicApi.get("/produtos/:id", requireApiScope("produtos:ler"), endpoint(async (req, res) => {
  res.json({ data: await product(req) });
}));
routerPublicApi.post("/produtos", requireApiScope("produtos:criar"), endpoint(async (req, res) => {
  const input = apiProductCreateSchema.parse(req.body);
  const key = idempotencyKey.parse(req.get("Idempotency-Key"));
  const result = await criarProduto(prisma, account(req), { ...input, chaveOperacao: productOperationKey(req.apiToken.id, key) });
  res.status(result.replay ? 200 : 201).json(result);
}));
routerPublicApi.patch("/produtos/:id", requireApiScope("produtos:editar"), endpoint(async (req, res) => {
  const row = await product(req);
  if (!row.produtoBaseId) throw new ApiError(409, "legacy_product", "Regularize o cadastro base deste produto no ERP antes de editar pela API.");
  const data = await editarProduto(prisma, account(req), row.produtoBaseId, row.id, req.body);
  res.json({ data });
}));
routerPublicApi.patch("/produtos/:id/situacao", requireApiScope("produtos:editar"), endpoint(async (req, res) => {
  const row = await product(req);
  if (!row.produtoBaseId) throw new ApiError(409, "legacy_product", "Regularize o cadastro base deste produto no ERP antes de alterar a situação pela API.");
  const data = await alterarSituacaoProduto(prisma, account(req), row.produtoBaseId, req.body);
  res.json({ data });
}));
routerPublicApi.post("/produtos/:id/reposicoes", requireApiScope("produtos:estoque"), endpoint(async (req, res) => {
  const row = await product(req);
  // Do not accept a different productId supplied in the body.
  const data = await reporEstoque(prisma, account(req), { ...req.body, produtoId: row.id });
  res.status(201).json({ data });
}));
routerPublicApi.post("/produtos/:id/descartes", requireApiScope("produtos:estoque"), endpoint(async (req, res) => {
  const row = await product(req);
  const data = await descartarEstoque(prisma, account(req), { ...req.body, produtoId: row.id });
  res.status(201).json({ data });
}));
routerPublicApi.get("/vendas", requireApiScope("vendas:ler"), endpoint(async (req, res) => {
  const { page, pageSize, search } = paginationSchema.parse(req.query);
  const where = { contaId: account(req), ...(search ? { Uid: { contains: search } } : {}) };
  const [data, total] = await Promise.all([
    prisma.vendas.findMany({ where, select: saleSelect, orderBy: { id: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.vendas.count({ where }),
  ]);
  res.json({ data, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
}));
routerPublicApi.get("/vendas/:id", requireApiScope("vendas:ler"), endpoint(async (req, res) => {
  const id = entityId.parse(req.params.id);
  const data = await prisma.vendas.findFirst({ where: { id, contaId: account(req) }, select: saleSelect });
  if (!data) throw new ApiError(404, "sale_not_found", "Venda não encontrada nesta conta.");
  // Fetch items through the tenant-owned sale, never by an unverified sale id.
  const [itens, pagamentos] = await Promise.all([
    prisma.itensVendas.findMany({ where: { vendaId: data.id }, select: { produtoId: true, servicoId: true, itemName: true, quantidade: true, valor: true }, orderBy: { id: "asc" } }),
    prisma.pagamentoVendas.findMany({ where: { vendaId: data.id }, select: { id: true, metodo: true, status: true, valor: true }, orderBy: { id: "asc" } }),
  ]);
  res.json({ data: { ...data, itens, pagamentos } });
}));
routerPublicApi.post("/vendas", requireApiScope("vendas:criar"), endpoint(async (req, res) => {
  const result = await createApiSale(req);
  if (!result.replay) void updateSales(account(req)).catch(() => console.warn("[api] Falha ao atualizar a lista de vendas em tempo real."));
  res.status(result.replay ? 200 : 201).json(result);
}));

routerPublicApi.get("/financeiro/categorias", requireApiScope("financeiro:ler"), endpoint(async (req, res) => {
  const { page, pageSize, search } = paginationSchema.parse(req.query);
  const where = { contaId: account(req), ...(search ? { nome: { contains: search } } : {}) };
  const [data, total] = await Promise.all([
    prisma.categoriaFinanceiro.findMany({ where, select: { id: true, nome: true, parentId: true }, orderBy: [{ nome: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.categoriaFinanceiro.count({ where }),
  ]);
  res.json({ data, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
}));
routerPublicApi.get("/financeiro/contas", requireApiScope("financeiro:saldo"), endpoint(async (req, res) => {
  const saldo = await saldoEPrevisaoApi(account(req));
  res.json({ data: saldo.contas, referencia: saldo.referencia });
}));
routerPublicApi.get("/financeiro/lancamentos", requireApiScope("financeiro:ler"), endpoint(async (req, res) => {
  const query = apiLancamentoQuerySchema.parse(req.query);
  const where = lancamentoWhereApi(account(req), query);
  const [rows, total] = await Promise.all([
    prisma.lancamentoFinanceiro.findMany({ where, select: lancamentoSelect, orderBy: [{ dataLancamento: "desc" }, { id: "desc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    prisma.lancamentoFinanceiro.count({ where }),
  ]);
  res.json({ data: rows.map(serializeLancamento), pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) } });
}));
routerPublicApi.get("/financeiro/lancamentos/:id", requireApiScope("financeiro:ler"), endpoint(async (req, res) => {
  const id = entityId.parse(req.params.id);
  const data = await prisma.lancamentoFinanceiro.findFirst({ where: { id, contaId: account(req) }, select: lancamentoSelect });
  if (!data) throw new ApiError(404, "entry_not_found", "Lançamento não encontrado nesta conta.");
  res.json({ data: serializeLancamento(data) });
}));
const criarLancamento = (tipo: "RECEITA" | "DESPESA") => endpoint(async (req, res) => {
  const body = { ...(req.body ?? {}) };
  if (body.tipo && body.tipo !== tipo) throw new ApiError(422, "entry_type_mismatch", `Este endpoint registra apenas ${tipo === "RECEITA" ? "receitas" : "despesas"}.`);
  delete body.tipo;
  const data = await criarLancamentoApi(account(req), tipo, body);
  notifyFinanceiroApi(account(req), { reason: "lancamento-api-criado", lancamentoId: data.id });
  res.status(201).json({ data });
});
routerPublicApi.post("/financeiro/receitas", requireApiScope("financeiro:criar"), criarLancamento("RECEITA"));
routerPublicApi.post("/financeiro/despesas", requireApiScope("financeiro:criar"), criarLancamento("DESPESA"));
routerPublicApi.post("/financeiro/lancamentos", requireApiScope("financeiro:criar"), endpoint(async (req, res) => {
  const tipo = req.body?.tipo;
  if (tipo !== "RECEITA" && tipo !== "DESPESA") throw new ApiError(422, "entry_type_required", "Informe tipo RECEITA ou DESPESA.");
  const body = { ...req.body };
  delete body.tipo;
  const data = await criarLancamentoApi(account(req), tipo, body);
  notifyFinanceiroApi(account(req), { reason: "lancamento-api-criado", lancamentoId: data.id });
  res.status(201).json({ data });
}));
routerPublicApi.get("/financeiro/saldo", requireApiScope("financeiro:saldo"), endpoint(async (req, res) => {
  res.json({ data: await saldoEPrevisaoApi(account(req)) });
}));
routerPublicApi.get("/financeiro/previsao", requireApiScope("financeiro:saldo"), endpoint(async (req, res) => {
  const saldo = await saldoEPrevisaoApi(account(req));
  res.json({ data: {
    referencia: saldo.referencia,
    fimDoMes: saldo.fimDoMes,
    saldoAtual: saldo.geral.saldoAtual,
    saldoPrevistoFimDoMes: saldo.geral.saldoPrevistoFimDoMes,
    contas: saldo.contas,
  } });
}));
routerPublicApi.use(routerOperacoesApi);
