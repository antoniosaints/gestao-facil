import Decimal from "decimal.js";
import type { Prisma, PrismaClient } from "../../../generated/client";
import type { CustomData } from "../../helpers/getCustomRequest";
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import { financialDateKey, startOfDay } from "../../helpers/financialDate";
import { saveOrdemServicoSchema } from "../../schemas/ordemservico";
import { assertAvailableAndDecrement } from "../loja/lojaInventoryService";
import { atualizarOrdemTx } from "../servicos/ordemEdicaoService";
import { lockOrdemFaturamento } from "../servicos/ordemFaturamentoLock";
import { createComboOrdemSaidas, restoreComboOrdemStock } from "../combos/comboService";
import { assertFutureSettlementAllowed, assertLancamentoDateAllowed } from "../financeiro/financeiroPolicyService";
import { apiEstornoSchema, apiOrdemCreateSchema, apiOrdemEfetivarSchema, apiOrdemPatchSchema } from "./schemas";
import { ApiError } from "./policy";
import { executarOperacaoApi } from "./idempotencia";
import { z } from "zod";

export const ordemSelect = {
  id: true, Uid: true, data: true, clienteId: true, operadorId: true, status: true,
  descricao: true, descricaoCliente: true, garantia: true, desconto: true, createdAt: true, updatedAt: true,
  ItensOrdensServico: { select: { id: true, tipo: true, itemName: true, produtoId: true, servicoId: true, quantidade: true, valor: true }, orderBy: { id: "asc" } },
  _count: { select: { ComboSaidas: true } },
} as const;
type Ordem = Prisma.OrdensServicoGetPayload<{ select: typeof ordemSelect }>;
export function serializeOrdem(ordem: Ordem) {
  const { ItensOrdensServico, _count, ...row } = ordem;
  const subtotal = ItensOrdensServico.reduce((s, i) => s.plus(new Decimal(i.valor).times(i.quantidade)), new Decimal(0));
  return { ...row, desconto: Number(row.desconto), valorTotal: subtotal.minus(row.desconto).toNumber(), possuiCombos: _count.ComboSaidas > 0, itens: ItensOrdensServico.map(i => ({ ...i, valor: Number(i.valor) })) };
}
export async function ordemDaConta(tx: Prisma.TransactionClient, contaId: number, id: number) {
  const ordem = await tx.ordensServico.findFirst({ where: { id, contaId }, select: ordemSelect });
  if (!ordem) throw new ApiError(404, "service_order_not_found", "Ordem de serviço não encontrada nesta conta.");
  return ordem;
}
function editavel(ordem: Ordem) {
  if (["FATURADA", "CANCELADA"].includes(ordem.status)) throw new ApiError(409, "service_order_locked", "A ordem faturada ou cancelada não pode ser editada ou faturada novamente.");
  if (ordem._count.ComboSaidas) throw new ApiError(409, "service_order_has_combos", "Ordens com combos devem ser movimentadas pelo ERP.");
}
async function validarReferencias(tx: Prisma.TransactionClient, contaId: number, input: z.output<typeof apiOrdemCreateSchema>) {
  if (!(await tx.clientesFornecedores.findFirst({ where: { id: input.clienteId, contaId }, select: { id: true } }))) throw new ApiError(404, "customer_not_found", "Cliente não encontrado nesta conta.");
  const produtos = await tx.produto.findMany({ where: { contaId, status: "ATIVO", id: { in: input.itens.filter(i => i.tipo === "PRODUTO").map(i => i.id) } }, select: { id: true, nome: true, saidas: true } });
  const servicos = await tx.servicos.findMany({ where: { contaId, status: true, id: { in: input.itens.filter(i => i.tipo === "SERVICO").map(i => i.id) } }, select: { id: true, nome: true } });
  const itens = input.itens.map(i => {
    const row = i.tipo === "PRODUTO" ? produtos.find(p => p.id === i.id) : servicos.find(s => s.id === i.id);
    if (!row) throw new ApiError(404, "order_item_not_found", "Um item não foi encontrado ou está inativo nesta conta.");
    if ("saidas" in row && row.saidas === false) throw new ApiError(409, "product_output_disabled", "Um produto não permite saídas.");
    return { ...i, nome: row.nome };
  });
  const subtotal = itens.reduce((s, i) => s.plus(new Decimal(i.valor).times(i.quantidade)), new Decimal(0));
  if (new Decimal(input.desconto).gt(subtotal)) throw new ApiError(422, "discount_above_total", "O desconto não pode superar o total dos itens.");
  return itens;
}
export async function criarOrdemApi(db: PrismaClient, custom: CustomData, tokenId: string, chave: string, body: unknown) {
  const input = apiOrdemCreateSchema.parse(body);
  return executarOperacaoApi(db, tokenId, chave, "ordem:criar", input, async tx => {
    const itens = await validarReferencias(tx, custom.contaId, input);
    const ordem = await tx.ordensServico.create({ data: { Uid: gerarIdUnicoComMetaFinal("OS"), contaId: custom.contaId, operadorId: custom.userId, clienteId: input.clienteId, data: startOfDay(input.data), status: input.status, descricao: input.descricao, descricaoCliente: input.descricaoCliente, garantia: String(input.garantia), desconto: input.desconto } });
    for (const item of itens) {
      if (item.tipo === "PRODUTO") {
        await assertAvailableAndDecrement(tx, custom.contaId, item.id, item.quantidade);
        await tx.movimentacoesEstoque.create({ data: { Uid: gerarIdUnicoComMetaFinal("MOV"), ordemId: ordem.id, produtoId: item.id, quantidade: item.quantidade, status: "CONCLUIDO", tipo: "SAIDA", clienteFornecedor: input.clienteId, contaId: custom.contaId, custo: item.valor } });
      }
      await tx.itensOrdensServico.create({ data: { ordemId: ordem.id, itemName: item.nome, tipo: item.tipo, produtoId: item.tipo === "PRODUTO" ? item.id : null, servicoId: item.tipo === "SERVICO" ? item.id : null, quantidade: item.quantidade, valor: item.valor } });
    }
    await tx.mensagensInteracoesOrdemServico.create({ data: { ordemId: ordem.id, autorId: custom.userId, data: startOfDay(input.data), mensagem: input.descricao || "Abertura da ordem de serviço pela API", tipo: "ABERTURA" } });
    return serializeOrdem(await ordemDaConta(tx, custom.contaId, ordem.id));
  });
}
export async function editarOrdemApi(db: PrismaClient, custom: CustomData, id: number, body: unknown) {
  const patch = apiOrdemPatchSchema.parse(body);
  return db.$transaction(async tx => {
    await lockOrdemFaturamento(tx, custom.contaId, id);
    const atual = await ordemDaConta(tx, custom.contaId, id);
    editavel(atual);
    const input = apiOrdemCreateSchema.parse({ data: financialDateKey(atual.data), clienteId: atual.clienteId, status: atual.status, descricao: atual.descricao, descricaoCliente: atual.descricaoCliente, garantia: Number(atual.garantia) || 0, desconto: Number(atual.desconto), itens: atual.ItensOrdensServico.map(i => ({ id: i.tipo === "PRODUTO" ? i.produtoId : i.servicoId, tipo: i.tipo, quantidade: i.quantidade, valor: Number(i.valor) })), ...patch });
    const itens = await validarReferencias(tx, custom.contaId, input);
    const data = saveOrdemServicoSchema.parse({ ...input, data: `${input.data}T00:00:00.000Z`, descricao: input.descricao ?? "", descricaoCliente: input.descricaoCliente ?? "", vendedorId: atual.operadorId, itens });
    await atualizarOrdemTx(tx, id, data, custom, { createComboOrdemSaidas, restoreComboOrdemStock });
    return serializeOrdem(await ordemDaConta(tx, custom.contaId, id));
  }, { isolationLevel: "ReadCommitted", timeout: 30000 });
}

export async function faturarOrdemApi(db: PrismaClient, custom: CustomData, tokenId: string, chave: string, id: number, acao: "efetivar" | "estornar", body: unknown) {
  const input = acao === "efetivar" ? apiOrdemEfetivarSchema.parse(body) : apiEstornoSchema.parse(body ?? {});
  return executarOperacaoApi(db, tokenId, chave, `ordem:${id}:${acao}`, input, async tx => {
    await lockOrdemFaturamento(tx, custom.contaId, id);
    const ordem = await ordemDaConta(tx, custom.contaId, id);
    const cobranca = await tx.cobrancasFinanceiras.findFirst({ where: { ordemServicoId: id, contaId: custom.contaId, status: { in: ["PENDENTE", "EFETIVADO"] } }, select: { id: true } });
    if (cobranca) throw new ApiError(409, "service_order_has_charge", "Regularize as cobranças ativas desta OS antes de faturar ou estornar pela API.");
    const financeiroWhere = { contaId: custom.contaId, clienteId: ordem.clienteId, descricao: `Faturamento OS ${ordem.Uid}`, tipo: "RECEITA" as const };
    if (acao === "efetivar") {
      editavel(ordem);
      const pagamento = apiOrdemEfetivarSchema.parse(input);
      const [conta, categoria] = await Promise.all([
        tx.contasFinanceiro.findFirst({ where: { id: pagamento.contaFinanceiraId, contaId: custom.contaId, finalidade: "OPERACIONAL" }, select: { id: true } }),
        tx.categoriaFinanceiro.findFirst({ where: { id: pagamento.categoriaId, contaId: custom.contaId }, select: { id: true } }),
      ]);
      if (!conta || !categoria) throw new ApiError(404, "financial_reference_not_found", "Conta operacional ou categoria não encontrada nesta conta.");
      try {
        await assertFutureSettlementAllowed(custom.contaId, [pagamento.dataPagamento], tx);
        await assertLancamentoDateAllowed(custom.contaId, pagamento.dataPagamento, tx);
      } catch (error) { throw new ApiError(422, "invalid_settlement", (error as Error).message); }
      const valor = new Decimal(serializeOrdem(ordem).valorTotal);
      if (valor.lte(0)) throw new ApiError(422, "empty_service_order", "A OS precisa ter valor maior que zero para faturar.");
      if (await tx.lancamentoFinanceiro.findFirst({ where: financeiroWhere, select: { id: true } })) throw new ApiError(409, "service_order_finance_exists", "A OS já possui lançamento de faturamento. Confira o financeiro antes de tentar novamente.");
      const data = startOfDay(pagamento.dataPagamento);
      await tx.lancamentoFinanceiro.create({ data: { ...financeiroWhere, Uid: gerarIdUnicoComMetaFinal("FIN"), categoriaId: categoria.id, contasFinanceiroId: conta.id, valorBruto: valor, valorTotal: valor, dataLancamento: data, status: "PAGO", formaPagamento: pagamento.metodoPagamento, parcelas: { create: { Uid: gerarIdUnicoComMetaFinal("PAR"), numero: 1, valor, valorPago: valor, vencimento: data, dataPagamento: data, pago: true, contaFinanceira: conta.id, formaPagamento: pagamento.metodoPagamento } } } });
      await tx.ordensServico.update({ where: { id, contaId: custom.contaId }, data: { status: "FATURADA" } });
    } else {
      if (ordem.status !== "FATURADA") throw new ApiError(409, "service_order_not_invoiced", "Apenas OS faturadas podem ser estornadas.");
      const financeiros = await tx.lancamentoFinanceiro.findMany({ where: financeiroWhere, select: { id: true, parcelas: { select: { cartaoVinculo: { select: { id: true } }, CobrancasFinanceiras: { select: { id: true } } } } } });
      if (financeiros.some(f => f.parcelas.some(p => p.cartaoVinculo || p.CobrancasFinanceiras.length))) throw new ApiError(409, "service_order_finance_linked", "O faturamento possui vínculos que impedem o estorno pela API.");
      // Mantém o comportamento do ERP: desfaz o faturamento, sem devolver estoque.
      await tx.lancamentoFinanceiro.deleteMany({ where: { ...financeiroWhere, id: { in: financeiros.map(f => f.id) } } });
      await tx.ordensServico.update({ where: { id, contaId: custom.contaId }, data: { status: "APROVADA" } });
    }
    return serializeOrdem(await ordemDaConta(tx, custom.contaId, id));
  });
}
