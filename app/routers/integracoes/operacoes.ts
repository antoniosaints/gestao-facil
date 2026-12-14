import { Router } from "express";
import { prisma } from "../../utils/prisma";
import { requireApiScope } from "../../middlewares/apiToken";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { endOfDay, startOfDay } from "../../helpers/financialDate";
import { ApiError, entityId, idempotencyKey, paginationSchema } from "../../services/api/policy";
import { account, endpoint, notifyFinanceiroApi } from "../../services/api/http";
import { apiOrdemQuerySchema, apiParcelaQuerySchema, apiServicoQuerySchema, apiServicoSituacaoSchema } from "../../services/api/schemas";
import { movimentarParcelaApi, parcelaSelect, serializeParcela } from "../../services/api/parcelas";
import { parcelaWhereApi } from "../../services/api/financeiroPolicy";
import { lancamentoSelect, serializeLancamento } from "../../services/api/financeiro";
import { criarServicoApi, editarServicoApi, servicoSelect } from "../../services/api/servicos";
import { criarOrdemApi, editarOrdemApi, faturarOrdemApi, ordemDaConta, ordemSelect, serializeOrdem } from "../../services/api/ordens";

/** Montado depois da autenticação por token da API pública. */
export const routerOperacoesApi = Router();
routerOperacoesApi.get("/financeiro/parcelas", requireApiScope("financeiro:ler"), endpoint(async (req, res) => {
  const query = apiParcelaQuerySchema.parse(req.query);
  const where = parcelaWhereApi(account(req), query);
  const [rows, total] = await Promise.all([
    prisma.parcelaFinanceiro.findMany({ where, select: { ...parcelaSelect, lancamento: { select: { id: true, Uid: true, descricao: true, tipo: true, clienteId: true } } }, orderBy: [{ vencimento: "asc" }, { id: "asc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    prisma.parcelaFinanceiro.count({ where }),
  ]);
  res.json({ data: rows.map(serializeParcela), pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) } });
}));
routerOperacoesApi.get("/financeiro/parcelas/:id", requireApiScope("financeiro:ler"), endpoint(async (req, res) => {
  const row = await prisma.parcelaFinanceiro.findFirst({ where: { id: entityId.parse(req.params.id), lancamento: { contaId: account(req) } }, select: parcelaSelect });
  if (!row) throw new ApiError(404, "installment_not_found", "Parcela não encontrada nesta conta.");
  res.json({ data: serializeParcela(row) });
}));
routerOperacoesApi.get("/financeiro/lancamentos/:id/parcelas", requireApiScope("financeiro:ler"), endpoint(async (req, res) => {
  const id = entityId.parse(req.params.id);
  if (!(await prisma.lancamentoFinanceiro.findFirst({ where: { id, contaId: account(req) }, select: { id: true } }))) throw new ApiError(404, "entry_not_found", "Lançamento não encontrado nesta conta.");
  const rows = await prisma.parcelaFinanceiro.findMany({ where: { lancamentoId: id, lancamento: { contaId: account(req) } }, select: parcelaSelect, orderBy: [{ numero: "asc" }, { id: "asc" }] });
  res.json({ data: rows.map(serializeParcela) });
}));
for (const acao of ["efetivar", "estornar"] as const) {
  routerOperacoesApi.post(`/financeiro/parcelas/:id/${acao}`, requireApiScope(`financeiro:${acao}`), endpoint(async (req, res) => {
    const id = entityId.parse(req.params.id);
    const result = await movimentarParcelaApi(prisma, { contaId: account(req), tokenId: req.apiToken.id }, id, acao, req.body, idempotencyKey.parse(req.get("Idempotency-Key")));
    if (!result.replay) notifyFinanceiroApi(account(req), { reason: `parcela-api-${acao}`, parcelaId: id });
    res.json(result);
  }));
}
routerOperacoesApi.get("/produtos/:id/movimentacoes", requireApiScope("produtos:ler"), endpoint(async (req, res) => {
  const produtoId = entityId.parse(req.params.id), contaId = account(req);
  if (!(await prisma.produto.findFirst({ where: { id: produtoId, contaId }, select: { id: true } }))) throw new ApiError(404, "product_not_found", "Produto não encontrado nesta conta.");
  const { page, pageSize, search } = paginationSchema.parse(req.query);
  const where = { produtoId, contaId, ...(search ? { notaFiscal: { contains: search } } : {}) };
  const [data, total] = await Promise.all([
    prisma.movimentacoesEstoque.findMany({ where, select: { id: true, Uid: true, tipo: true, quantidade: true, custo: true, data: true, status: true, notaFiscal: true, vendaId: true, ordemId: true }, orderBy: [{ data: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.movimentacoesEstoque.count({ where }),
  ]);
  res.json({ data, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
}));
routerOperacoesApi.get("/vendas/:id/lancamentos", requireApiScope("vendas:ler"), requireApiScope("financeiro:ler"), endpoint(async (req, res) => {
  const vendaId = entityId.parse(req.params.id), contaId = account(req);
  if (!(await prisma.vendas.findFirst({ where: { id: vendaId, contaId }, select: { id: true } }))) throw new ApiError(404, "sale_not_found", "Venda não encontrada nesta conta.");
  const data = await prisma.lancamentoFinanceiro.findMany({ where: { vendaId, contaId, ignorado: false }, select: lancamentoSelect, orderBy: { id: "asc" } });
  res.json({ data: data.map(serializeLancamento) });
}));
routerOperacoesApi.get("/servicos", requireApiScope("servicos:ler"), endpoint(async (req, res) => {
  const { page, pageSize, search, status } = apiServicoQuerySchema.parse(req.query);
  const where = { contaId: account(req), ...(status !== undefined ? { status } : {}), ...(search ? { OR: [{ nome: { contains: search } }, { Uid: { contains: search } }] } : {}) };
  const [data, total] = await Promise.all([
    prisma.servicos.findMany({ where, select: servicoSelect, orderBy: [{ nome: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }), prisma.servicos.count({ where }),
  ]);
  res.json({ data, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
}));
routerOperacoesApi.post("/servicos", requireApiScope("servicos:criar"), endpoint(async (req, res) => {
  const result = await criarServicoApi(prisma, account(req), req.apiToken.id, idempotencyKey.parse(req.get("Idempotency-Key")), req.body);
  res.status(result.replay ? 200 : 201).json(result);
}));
// Rotas fixas antes de /servicos/:id.
routerOperacoesApi.get("/servicos/ordens", requireApiScope("ordens-servico:ler"), endpoint(async (req, res) => {
  const query = apiOrdemQuerySchema.parse(req.query);
  const where = { contaId: account(req), ...(query.status ? { status: query.status } : {}), ...(query.clienteId ? { clienteId: query.clienteId } : {}), ...(query.search ? { OR: [{ Uid: { contains: query.search } }, { descricao: { contains: query.search } }] } : {}), ...(query.inicio || query.fim ? { data: { ...(query.inicio ? { gte: startOfDay(query.inicio) } : {}), ...(query.fim ? { lte: endOfDay(query.fim) } : {}) } } : {}) };
  const [rows, total] = await Promise.all([
    prisma.ordensServico.findMany({ where, select: ordemSelect, orderBy: [{ data: "desc" }, { id: "desc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }), prisma.ordensServico.count({ where }),
  ]);
  res.json({ data: rows.map(serializeOrdem), pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) } });
}));
routerOperacoesApi.post("/servicos/ordens", requireApiScope("ordens-servico:criar"), endpoint(async (req, res) => {
  const result = await criarOrdemApi(prisma, getCustomRequest(req).customData, req.apiToken.id, idempotencyKey.parse(req.get("Idempotency-Key")), req.body);
  res.status(result.replay ? 200 : 201).json(result);
}));
routerOperacoesApi.get("/servicos/ordens/:id", requireApiScope("ordens-servico:ler"), endpoint(async (req, res) => {
  res.json({ data: serializeOrdem(await ordemDaConta(prisma, account(req), entityId.parse(req.params.id))) });
}));
routerOperacoesApi.patch("/servicos/ordens/:id", requireApiScope("ordens-servico:editar"), endpoint(async (req, res) => {
  res.json({ data: await editarOrdemApi(prisma, getCustomRequest(req).customData, entityId.parse(req.params.id), req.body) });
}));
for (const acao of ["efetivar", "estornar"] as const) {
  routerOperacoesApi.post(`/servicos/ordens/:id/${acao}`, requireApiScope(`ordens-servico:${acao}`), endpoint(async (req, res) => {
    const result = await faturarOrdemApi(prisma, getCustomRequest(req).customData, req.apiToken.id, idempotencyKey.parse(req.get("Idempotency-Key")), entityId.parse(req.params.id), acao, req.body);
    if (!result.replay) notifyFinanceiroApi(account(req), { reason: `ordem-api-${acao}`, ordemId: Number(req.params.id) });
    res.json(result);
  }));
}
routerOperacoesApi.get("/servicos/:id", requireApiScope("servicos:ler"), endpoint(async (req, res) => {
  const data = await prisma.servicos.findFirst({ where: { id: entityId.parse(req.params.id), contaId: account(req) }, select: servicoSelect });
  if (!data) throw new ApiError(404, "service_not_found", "Serviço não encontrado nesta conta.");
  res.json({ data });
}));
routerOperacoesApi.patch("/servicos/:id", requireApiScope("servicos:editar"), endpoint(async (req, res) => {
  res.json({ data: await editarServicoApi(prisma, account(req), entityId.parse(req.params.id), req.body) });
}));
routerOperacoesApi.patch("/servicos/:id/situacao", requireApiScope("servicos:editar"), endpoint(async (req, res) => {
  res.json({ data: await editarServicoApi(prisma, account(req), entityId.parse(req.params.id), apiServicoSituacaoSchema.parse(req.body)) });
}));
