import type { Prisma } from "../../../generated";
import { prisma } from "../../utils/prisma";
import { saldoParcela, cobrancaError } from "../clientes/clienteCobrancaPolicy";
import { itensCobrancaSelect } from "../clientes/clienteCobrancaService";
import { totaisCobrancaCliente } from "./inadimplenciaCobrancaPolicy";
import { parcelaDeContaContabilizada } from "./contaFinanceiraCalculosPolicy";

export async function resumoCobrancaCliente(contaId: number, clienteId: number, db: Prisma.TransactionClient = prisma) {
  const parcelas = await db.parcelaFinanceiro.findMany({
    where: { ...parcelaDeContaContabilizada, ignorado: false, lancamento: { contaId, clienteId, tipo: "RECEITA", ignorado: false } },
    select: { pago: true, valor: true, valorPago: true, vencimento: true },
  });
  return totaisCobrancaCliente(parcelas);
}

export async function contextoCobrancaRapida(contaId: number, lancamentoId: number) {
  const lancamento = await prisma.lancamentoFinanceiro.findFirst({
    where: { id: lancamentoId, contaId, tipo: "RECEITA", ignorado: false, clienteId: { not: null } },
    select: { id: true, descricao: true, clienteId: true,
      cliente: { select: { id: true, nome: true, documento: true } } },
  });
  if (!lancamento?.clienteId || !lancamento.cliente)
    throw cobrancaError("Receita com cliente não encontrada.", 404);
  const [parcelas, totais] = await Promise.all([
    prisma.parcelaFinanceiro.findMany({
      where: { ...parcelaDeContaContabilizada, pago: false, ignorado: false,
        lancamento: { contaId, clienteId: lancamento.clienteId, tipo: "RECEITA", ignorado: false } },
      select: itensCobrancaSelect,
      orderBy: [{ vencimento: "asc" }, { id: "asc" }],
    }),
    resumoCobrancaCliente(contaId, lancamento.clienteId),
  ]);
  const config = await prisma.parametrosConta.findUnique({ where: { contaId },
    select: { chavePix: true, permitirCriacaoCobranca: true } });
  return { lancamento, cliente: lancamento.cliente, parcelas: parcelas
    .map(p => ({ ...p, valor: saldoParcela(p) })).filter(p => p.valor > 0),
    totais, chavePix: config?.chavePix?.trim() || "", permitirCriacaoCobranca: config?.permitirCriacaoCobranca ?? true };
}
