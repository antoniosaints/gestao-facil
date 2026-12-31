import { avisoLimiteCartao, ConfirmacaoLimiteCartaoError } from './cartaoLimitePolicy';
import { cartaoVinculoInclude, impedimentoVinculoCartao } from "./cartaoLancamentoPolicy";
import Decimal from "decimal.js";
import type { Prisma, PrismaClient, MetodoPagamento } from "../../../generated/client";
import { resumoPagamentoFatura } from './cartaoPagamentoPolicy';
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import { financialDateKey } from "../../helpers/financialDate";
import {
  assertFutureSettlementAllowed,
  assertLancamentoDateAllowed,
  assertTransferAllowed,
} from "./financeiroPolicyService";
import {
  cicloFatura,
  cicloFaturaPorVencimento,
  dataDaFatura,
  diaFinanceiro,
  dinheiro,
  fail,
  lembreteMensal,
  somarMes,
} from "./planejamentoPolicy";
import type {
  CaixinhaInput,
  CartaoInput,
  MovimentoInput,
  PagamentoInput,
} from "./planejamentoSchemas";
type Db = Prisma.TransactionClient;

export async function contaOperacional(
  db: Db,
  contaId: number,
  id: number | null | undefined,
) {
  if (id == null) return null;
  const conta = await db.contasFinanceiro.findFirst({
    where: { id, contaId, finalidade: "OPERACIONAL" },
  });
  if (!conta)
    fail(
      "Conta financeira não encontrada ou indisponível para esta operação.",
      404,
    );
  return conta;
}
async function categoria(
  db: Db,
  contaId: number,
  nome: string,
  id?: number | null,
) {
  if (id) {
    const item = await db.categoriaFinanceiro.findFirst({
      where: { id, contaId },
    });
    if (!item) fail("Categoria financeira não encontrada.", 404);
    return item.id;
  }
  const item = await db.categoriaFinanceiro.findFirst({
    where: { contaId, nome },
  });
  return (
    item?.id ??
    (
      await db.categoriaFinanceiro.create({
        data: { contaId, nome, Uid: gerarIdUnicoComMetaFinal("CAT") },
      })
    ).id
  );
}
async function lancamento(
  db: Db,
  contaId: number,
  contaFinanceiraId: number,
  tipo: "RECEITA" | "DESPESA",
  valor: Decimal,
  data: Date,
  descricao: string,
  origemSistema: "CAIXINHA" | "CARTAO",
  categoriaId: number,
  formaPagamento: MetodoPagamento = 'TRANSFERENCIA',
) {
  return db.lancamentoFinanceiro.create({
    data: {
      contaId,
      Uid: gerarIdUnicoComMetaFinal("FIN"),
      descricao: descricao.slice(0, 191),
      tipo,
      valorTotal: valor,
      valorBruto: valor,
      formaPagamento,
      status: "PAGO",
      origemSistema,
      contasFinanceiroId: contaFinanceiraId,
      categoriaId,
      dataLancamento: data,
      parcelas: {
        create: {
          Uid: gerarIdUnicoComMetaFinal("PAR"),
          numero: 1,
          valor,
          vencimento: data,
          pago: true,
          valorPago: valor,
          dataPagamento: data,
          contaFinanceira: contaFinanceiraId,
          formaPagamento,
        },
      },
    },
  });
}
async function validarData(db: Db, contaId: number, data: Date) {
  if (financialDateKey(data) > financialDateKey(new Date()))
    fail(
      "Use uma data até hoje para registrar uma movimentação. Para depósitos futuros, configure o lembrete mensal.",
    );
  await assertLancamentoDateAllowed(contaId, data, db);
  await assertFutureSettlementAllowed(contaId, [data], db);
}
function movimentoIgual(
  existing: {
    caixinhaId: number;
    tipo: string;
    valor: unknown;
    data: Date;
    contaFinanceiraId: number | null;
    competencia: string | null;
  },
  id: number,
  input: MovimentoInput,
) {
  if (
    existing.caixinhaId !== id ||
    existing.tipo !== input.tipo ||
    !new Decimal(String(existing.valor)).eq(input.valor) ||
    dataDaFatura(existing.data) !== input.data ||
    existing.contaFinanceiraId !== input.contaFinanceiraId ||
    existing.competencia !== (input.competencia ?? null)
  )
    fail("Esta chave de operação já foi utilizada com outros dados.", 409);
}

export class PlanejamentoFinanceiroService {
  constructor(private db: PrismaClient) {}
  private transaction<T>(operation: (tx: Db) => Promise<T>) {
    return this.db.$transaction(operation, { isolationLevel: "ReadCommitted", timeout: 30000, maxWait: 5000 });
  }
  async caixinhas(contaId: number) {
    const rows = await this.db.caixinha.findMany({
      where: { contaId, excluidaEm: null },
      orderBy: [{ ativa: "desc" }, { nome: "asc" }],
      include: {
        movimentos: {
          where: { competencia: { not: null } },
          select: { competencia: true },
        },
      },
    });
    return rows.map(({ movimentos, ...row }) => ({
      ...row,
      saldo: Number(row.saldo),
      metaValor: row.metaValor ? Number(row.metaValor) : null,
      depositoMensal: row.depositoMensal ? Number(row.depositoMensal) : null,
      metaData: row.metaData ? financialDateKey(row.metaData) : null,
      lembrete: lembreteMensal(
        row,
        movimentos.flatMap((m) => (m.competencia ? [m.competencia] : [])),
      ),
    }));
  }
  async salvarCaixinha(contaId: number, input: CaixinhaInput, id?: number) {
    return this.transaction(async (tx) => {
      await contaOperacional(tx, contaId, input.contaSaidaId);
      if (
        id &&
        (
          await tx.caixinha.updateMany({
            where: { id, contaId, excluidaEm: null },
            data: { updatedAt: new Date() },
          })
        ).count !== 1
      )
        fail("Caixinha não encontrada.", 404);
      const existente = id
        ? await tx.caixinha.findFirst({ where: { id, contaId, excluidaEm: null } })
        : null;
      if (id && !existente) fail("Caixinha não encontrada.", 404);
      if (!input.ativa && existente && new Decimal(existente.saldo).gt(0))
        fail("Saque o saldo antes de arquivar a caixinha.");
      const data = {
        ...input,
        metaData: input.metaData ? diaFinanceiro(input.metaData) : null,
        agendamentoInicio: input.depositoMensal
          ? (existente?.agendamentoInicio ??
            financialDateKey(new Date()).slice(0, 7))
          : null,
      };
      if (existente) {
        await tx.contasFinanceiro.update({
          where: { id: existente.contaReservaId },
          data: { nome: `Caixinha · ${input.nome}`, corDestaque: input.cor },
        });
        return tx.caixinha.update({ where: { id: existente.id }, data });
      }
      const conta = await tx.contasFinanceiro.create({
        data: {
          contaId,
          Uid: gerarIdUnicoComMetaFinal("CON"),
          nome: `Caixinha · ${input.nome}`,
          finalidade: "CAIXINHA",
          corDestaque: input.cor,
        },
      });
      return tx.caixinha.create({
        data: { ...data, contaId, contaReservaId: conta.id },
      });
    });
  }
  async excluirCaixinha(contaId: number, id: number) {
    return this.transaction(async (tx) => {
      const locked = await tx.caixinha.updateMany({
        where: { id, contaId, excluidaEm: null },
        data: { updatedAt: new Date() },
      });
      if (locked.count !== 1) fail("Caixinha não encontrada.", 404);
      const caixinha = await tx.caixinha.findFirstOrThrow({ where: { id, contaId } });
      if (!new Decimal(caixinha.saldo).isZero())
        fail("Retire o saldo da caixinha antes de excluí-la.", 409);
      await tx.caixinha.update({
        where: { id: caixinha.id },
        data: { ativa: false, excluidaEm: new Date() },
      });
      return { id: caixinha.id };
    });
  }
  async movimentos(contaId: number, id: number, page = 1) {
    const caixinha = await this.db.caixinha.findFirst({
      where: { id, contaId },
    });
    if (!caixinha) fail("Caixinha não encontrada.", 404);
    const where = { caixinhaId: id, contaId };
    const [rows, total] = await Promise.all([
      this.db.caixinhaMovimento.findMany({
        where,
        take: 20,
        skip: (page - 1) * 20,
        orderBy: [{ data: "desc" }, { id: "desc" }],
      }),
      this.db.caixinhaMovimento.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        ...row,
        valor: Number(row.valor),
        data: dataDaFatura(row.data),
      })),
      page,
      totalPages: Math.max(1, Math.ceil(total / 20)),
      total,
    };
  }
  async movimentar(
    contaId: number,
    usuarioId: number,
    id: number,
    input: MovimentoInput,
  ) {
    const valor = dinheiro(input.valor),
      data = diaFinanceiro(input.data);
    const operacao = async (tx: Db) => {
      const existing = await tx.caixinhaMovimento.findUnique({
        where: {
          contaId_chaveOperacao: {
            contaId,
            chaveOperacao: input.chaveOperacao,
          },
        },
      });
      if (existing) {
        movimentoIgual(existing, id, input);
        return existing;
      }
      const box = await tx.caixinha.findFirst({
        where: { id, contaId, ativa: true, excluidaEm: null },
      });
      if (!box) fail("Caixinha não encontrada ou arquivada.", 404);
      const conta = await contaOperacional(
        tx,
        contaId,
        input.contaFinanceiraId,
      );
      await validarData(tx, contaId, data);
      if (conta) await assertTransferAllowed(contaId, tx);
      if (input.competencia) {
        if (
          input.tipo !== "DEPOSITO" ||
          !box.depositoMensal ||
          !box.diaDeposito ||
          !box.agendamentoInicio ||
          input.competencia < box.agendamentoInicio ||
          input.competencia > financialDateKey(data).slice(0, 7)
        )
          fail("Competência inválida para o depósito agendado.");
      }
      const claimed = await tx.caixinha.updateMany({
        where: {
          id,
          contaId,
          ativa: true,
          excluidaEm: null,
          ...(input.tipo === "SAQUE" ? { saldo: { gte: valor } } : {}),
        },
        data: {
          saldo:
            input.tipo === "DEPOSITO"
              ? { increment: valor }
              : { decrement: valor },
        },
      });
      if (claimed.count !== 1)
        fail(
          "Saldo insuficiente ou caixinha indisponível. Recarregue os dados.",
          409,
        );
      let lancamentoId: number | null = null;
      if (conta) {
        const cat = await categoria(tx, contaId, "Transferência entre contas");
        const descricao = `${input.tipo === "DEPOSITO" ? "Depósito" : "Saque"} · ${box.nome}${input.observacao ? ` · ${input.observacao}` : ""}`;
        // A reserva é controlada pelo saldo da caixinha. Somente a conta
        // operacional recebe uma movimentação financeira, sem contrapartida.
        const movimentoConta = await lancamento(
          tx, contaId, conta.id,
          input.tipo === "DEPOSITO" ? "DESPESA" : "RECEITA",
          valor, data, descricao, "CAIXINHA", cat,
        );
        lancamentoId = movimentoConta.id;
      }
      return tx.caixinhaMovimento.create({
        data: {
          contaId,
          caixinhaId: id,
          chaveOperacao: input.chaveOperacao,
          tipo: input.tipo,
          valor,
          data,
          contaFinanceiraId: conta?.id ?? null,
          competencia: input.competencia ?? null,
          observacao: input.observacao,
          lancamentoId,
          usuarioId,
        },
      });
    };
    try {
      return await this.transaction(operacao);
    } catch (error: any) {
      if (error?.code === "P2002") {
        const existing = await this.db.caixinhaMovimento.findUnique({
          where: {
            contaId_chaveOperacao: {
              contaId,
              chaveOperacao: input.chaveOperacao,
            },
          },
        });
        if (existing) {
          movimentoIgual(existing, id, input);
          return existing;
        }
        fail("O depósito deste agendamento já foi registrado.", 409);
      }
      throw error;
    }
  }
  async cartoes(contaId: number) {
    const [rows, totais] = await Promise.all([
      this.db.cartaoCredito.findMany({
        where: { contaId, excluidoEm: null },
        orderBy: [{ ativo: "desc" }, { nome: "asc" }],
        include: { _count: { select: { faturas: { where: { parcelas: { some: {} } } } } } },
      }),
      this.db.faturaCartao.findMany({
        where: { contaId, paga: false },
        include: { parcelas: { select: { pagamentoIndividualId: true, parcela: { select: { valor: true, pago: true } } } } },
      }),
    ]);
    const hoje = diaFinanceiro(financialDateKey(new Date())).getTime();
    return rows.map(({ _count, ...row }) => {
      const utilizado = totais.filter(t => t.cartaoId === row.id).reduce((total, f) => total.plus(resumoPagamentoFatura(f).saldoDevedor), new Decimal(0)).toNumber();
      return {
        ...row,
        limite: Number(row.limite),
        possuiParcelasVinculadas: _count.faturas > 0,
        utilizado,
        disponivel: Math.max(0, Number(row.limite) - utilizado),
        faturas: totais.filter(f => f.cartaoId === row.id && resumoPagamentoFatura(f).saldoDevedor > 0)
          .sort((a, b) => a.vencimento.getTime() - b.vencimento.getTime() || a.id - b.id)
          .slice(0, 3).map((f) => ({
          ...f,
          ...resumoPagamentoFatura(f),
          fechamento: dataDaFatura(f.fechamento),
          vencimento: dataDaFatura(f.vencimento),
          lembrar:
            row.lembrarVencimento &&
            f.vencimento.getTime() - hoje <= row.diasLembrete * 86400000,
        })),
      };
    });
  }
  async salvarCartao(contaId: number, input: CartaoInput, id?: number) {
    return this.transaction(async (tx) => {
      await contaOperacional(tx, contaId, input.contaPagamentoId);
      if (
        id &&
        (
          await tx.cartaoCredito.updateMany({
            where: { id, contaId, excluidoEm: null },
            data: { updatedAt: new Date() },
          })
        ).count !== 1
      )
        fail("Cartão não encontrado.", 404);
      const existente = id
        ? await tx.cartaoCredito.findFirst({ where: { id, contaId, excluidoEm: null } })
        : null;
      if (id && !existente) fail("Cartão não encontrado.", 404);
      if (
        !input.ativo &&
        existente &&
        (await tx.faturaCartao.count({
          where: { cartaoId: id, paga: false, valor: { gt: 0 } },
        }))
      )
        fail("Quite as faturas em aberto antes de arquivar o cartão.");
      if (existente) {
        await tx.contasFinanceiro.update({
          where: { id: existente.contaControleId },
          data: { nome: `Cartão · ${input.nome}`, corDestaque: input.cor },
        });
        return tx.cartaoCredito.update({
          where: { id: existente.id },
          data: input,
        });
      }
      const conta = await tx.contasFinanceiro.create({
        data: {
          contaId,
          Uid: gerarIdUnicoComMetaFinal("CON"),
          nome: `Cartão · ${input.nome}`,
          finalidade: "CARTAO",
          corDestaque: input.cor,
        },
      });
      return tx.cartaoCredito.create({
        data: { ...input, contaId, contaControleId: conta.id },
      });
    });
  }
  async excluirCartao(contaId: number, id: number) {
    return this.transaction(async (tx) => {
      const locked = await tx.cartaoCredito.updateMany({
        where: { id, contaId, excluidoEm: null },
        data: { updatedAt: new Date() },
      });
      if (locked.count !== 1) fail("Cartão não encontrado.", 404);
      const parcelas = await tx.cartaoParcela.count({
        where: { fatura: { contaId, cartaoId: id } },
      });
      if (parcelas > 0)
        fail("Não é possível excluir um cartão com parcelas vinculadas, inclusive de faturas pagas.", 409);
      await tx.cartaoCredito.update({
        where: { id, contaId },
        data: { ativo: false, excluidoEm: new Date() },
      });
      return { id };
    });
  }
  async faturas(contaId: number, cartaoId: number, page = 1) {
    if (
      !(await this.db.cartaoCredito.findFirst({
        where: { id: cartaoId, contaId },
      }))
    )
      fail("Cartão não encontrado.", 404);
    const where = { contaId, cartaoId, valor: { gt: 0 } };
    const [items, total] = await Promise.all([
      this.db.faturaCartao.findMany({
        where,
        orderBy: [{ vencimento: "asc" }, { id: "asc" }],
        take: 12,
        skip: (page - 1) * 12,
        include: { _count: { select: { parcelas: true } }, parcelas: { select: { pagamentoIndividualId: true, parcela: { select: { valor: true, pago: true } } } } },
      }),
      this.db.faturaCartao.count({ where }),
    ]);
    return {
      items: items.map((f) => ({
        ...f,
        ...resumoPagamentoFatura(f),
        fechamento: dataDaFatura(f.fechamento),
        vencimento: dataDaFatura(f.vencimento),
      })),
      page,
      total,
      totalPages: Math.max(1, Math.ceil(total / 12)),
    };
  }
  async detalheFatura(contaId: number, id: number) {
    const fatura = await this.db.faturaCartao.findFirst({
      where: { id, contaId },
      include: {
        cartao: true,
        pagamento: { select: { id: true, dataLancamento: true, valorTotal: true, ContasFinanceiro: { select: { nome: true } } } },
        parcelas: {
          orderBy: { id: "asc" },
          include: {
            pagamentoIndividual: { select: { id: true, dataLancamento: true, valorTotal: true, ContasFinanceiro: { select: { nome: true } } } },
            parcela: {
              include: {
                ContaFinanceira: { select: { nome: true } },
                lancamento: {
                  select: {
                    id: true,
                    descricao: true,
                    dataLancamento: true,
                    categoria: { select: { nome: true } },
                    parcelas: { select: { numero: true, pago: true, cartaoVinculo: { select: { fatura: { select: { paga: true } } } } } },
                    tipo: true,
                    contaId: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!fatura) fail("Fatura não encontrada.", 404);
    const abertas = await this.db.faturaCartao.findMany({
      where: { contaId, cartaoId: fatura.cartaoId, paga: false },
      include: { parcelas: { select: { pagamentoIndividualId: true, parcela: { select: { valor: true, pago: true } } } } },
    });
    const utilizado = abertas.reduce((sum, f) => sum.plus(resumoPagamentoFatura(f).saldoDevedor), new Decimal(0)).toNumber();
    const individuais = fatura.parcelas.flatMap(v => v.pagamentoIndividual ? [{
      id: `parcela-${v.id}`, tipo: "PAGAMENTO_INDIVIDUAL", data: financialDateKey(v.pagamentoIndividual.dataLancamento),
      valor: Number(v.pagamentoIndividual.valorTotal), descricao: `Pagamento da parcela ${v.parcela.numero}`,
      conta: v.pagamentoIndividual.ContasFinanceiro?.nome ?? null,
    }] : v.parcela.pago && v.parcela.dataPagamento && !fatura.pagamentoId ? [{
      id: `parcela-${v.id}`, tipo: "PAGAMENTO_INDIVIDUAL", data: financialDateKey(v.parcela.dataPagamento),
      valor: Number(v.parcela.valorPago ?? v.parcela.valor), descricao: `Pagamento da parcela ${v.parcela.numero}`,
      conta: v.parcela.ContaFinanceira?.nome ?? null,
    }] : []);
    const consolidado = fatura.pagamento && !fatura.parcelas.some(v => v.pagamentoIndividualId === fatura.pagamentoId)
      ? [{ id: `fatura-${fatura.id}`, tipo: "PAGAMENTO_FATURA", data: financialDateKey(fatura.pagamento.dataLancamento),
        valor: Number(fatura.pagamento.valorTotal), descricao: "Pagamento da fatura", conta: fatura.pagamento.ContasFinanceiro?.nome ?? null }] : [];
    return {
      ...fatura,
      ...resumoPagamentoFatura(fatura),
      fechamento: dataDaFatura(fatura.fechamento),
      vencimento: dataDaFatura(fatura.vencimento),
      cartao: { ...fatura.cartao, limite: Number(fatura.cartao.limite), utilizado, disponivel: Math.max(0, Number(fatura.cartao.limite) - utilizado) },
      historico: [...individuais, ...consolidado].sort((a, b) => b.data.localeCompare(a.data) || a.id.localeCompare(b.id)),
      parcelas: fatura.parcelas.map((v) => ({
        id: v.id,
        parcelaId: v.parcelaId,
        lancamentoId: v.parcela.lancamento.id,
        descricao: v.parcela.lancamento.descricao,
        categoria: v.parcela.lancamento.categoria.nome,
        dataLancamento: financialDateKey(v.parcela.lancamento.dataLancamento),
        totalParcelas: v.parcela.lancamento.parcelas.filter(p => p.numero > 0).length,
        parcelasPagas: v.parcela.lancamento.parcelas.filter(p => p.numero > 0 && p.pago).length,
        dataPagamento: v.parcela.dataPagamento ? financialDateKey(v.parcela.dataPagamento) : null,
        podeDesvincular: !fatura.paga && !v.parcela.lancamento.parcelas.some(p => p.cartaoVinculo && (p.pago || p.cartaoVinculo.fatura.paga)),
        numero: v.parcela.numero,
        valor: Number(v.parcela.valor),
        pago: v.parcela.pago,
        pagoIndividualmente: Boolean(v.pagamentoIndividualId),
      })),
    };
  }
  async vincular(contaId: number, cartaoId: number, lancamentoId: number, confirmacaoLimiteCartao?: string) {
    return this.transaction((tx) =>
      vincularLancamentoCartao(tx, contaId, cartaoId, lancamentoId, { confirmacaoLimiteCartao }),
    );
  }
  async desvincular(contaId: number, lancamentoId: number) {
    return this.transaction(tx => desvincularLancamentoCartao(tx, contaId, lancamentoId));
  }
  async recalcularVinculo(contaId: number, lancamentoId: number) {
    return this.transaction(async tx => {
      // O snapshot restaura o primeiro vencimento; a mesma transação impede
      // qualquer alteração parcial e recusa faturas ou parcelas já pagas.
      const anterior = await desvincularLancamentoCartao(tx, contaId, lancamentoId);
      return vincularLancamentoCartao(tx, contaId, anterior.cartaoId, lancamentoId, { recalcular: true });
    });
  }
  async pagarFatura(contaId: number, id: number, input: PagamentoInput) {
    const data = diaFinanceiro(input.data);
    return this.transaction(async (tx) => {
      const info = await tx.faturaCartao.findFirst({ where: { id, contaId } });
      if (!info) fail("Fatura não encontrada.", 404);
      await tx.cartaoCredito.update({
        where: { id: info.cartaoId, contaId },
        data: { updatedAt: new Date() },
      });
      const fatura = await tx.faturaCartao.findFirst({
        where: { id, contaId },
        include: { parcelas: { include: { parcela: true } } },
      });
      if (!fatura) fail("Fatura não encontrada.", 404);
      if (fatura.paga) return { id, jaPaga: true };
      if (!fatura.parcelas.length || new Decimal(fatura.valor).lte(0)) fail("A fatura não possui parcelas para pagar.");
      const source = await contaOperacional(
        tx,
        contaId,
        input.contaFinanceiraId,
      );
      if (!source) fail("Informe a conta de pagamento.");
      await validarData(tx, contaId, data);

      const real = fatura.parcelas.reduce(
        (sum, item) => sum.plus(item.parcela.valor),
        new Decimal(0),
      );
      if (!real.eq(fatura.valor))
        fail("Os valores da fatura foram alterados. Recarregue os dados.", 409);
      const claim = await tx.faturaCartao.updateMany({
        where: { id, contaId, paga: false },
        data: {
          paga: true,
          pagaEm: data,
          contaPagamentoId: source.id,
          chavePagamento: input.chaveOperacao,
        },
      });
      if (claim.count !== 1) fail("A fatura já foi paga em outra sessão.", 409);
      const efetivados = await efetivarItens(
        tx, contaId, fatura.parcelas.map(v => v.parcelaId), data, source.id,
      );
      return {
        id,
        jaPaga: false,
        efetivados,
      };
    });
  }
  async efetivarFatura(contaId: number, id: number) {
    return this.transaction(async (tx) => {
      let fatura = await tx.faturaCartao.findFirst({
        where: { id, contaId },
        include: { cartao: true, parcelas: true },
      });
      if (!fatura || !fatura.paga || !fatura.pagaEm)
        fail("Pague a fatura antes de efetivar seus lançamentos.", 409);
      await tx.cartaoCredito.update({
        where: { id: fatura.cartaoId },
        data: { updatedAt: new Date() },
      });
      fatura = await tx.faturaCartao.findFirst({ where: { id, contaId }, include: { cartao: true, parcelas: true } });
      if (!fatura?.paga || !fatura.pagaEm) fail("A fatura não está paga. Recarregue os dados.", 409);
      await efetivarItens(
        tx,
        contaId,
        fatura.parcelas.map((v) => v.parcelaId),
        fatura.pagaEm,
      );
      return { id };
    });
  }
  async vinculoLancamento(contaId: number, lancamentoId: number) {
    const item = await this.db.lancamentoFinanceiro.findFirst({
      where: { id: lancamentoId, contaId },
      include: { recorrencia: true, parcelas: { include: { cartaoVinculo: { include: cartaoVinculoInclude } } } },
    });
    if (!item) fail("Lançamento não encontrado.", 404);
    const vinculos = item.parcelas.flatMap(p => p.cartaoVinculo ? [p.cartaoVinculo] : []);
    const motivo = impedimentoVinculoCartao(item);
    const faturas = [...new Map(vinculos.map(v => [v.fatura.id, v.fatura])).values()];
    return {
      id: item.id, descricao: item.descricao, valorTotal: Number(item.valorTotal),
      dataLancamento: financialDateKey(item.dataLancamento), numeroParcelas: item.parcelas.length,
      parcelasPendentes: item.parcelas.filter(p => !p.pago).length,
      valorPendente: item.parcelas.filter(p => !p.pago).reduce((s, p) => s.plus(p.valor), new Decimal(0)).toNumber(),
      podeVincular: !motivo, motivo,
      cartao: vinculos[0]?.fatura.cartao ?? null,
      faturas: faturas.map(f => ({ ...f, vencimento: dataDaFatura(f.vencimento) })),
      podeDesvincular: vinculos.length > 0 && !faturas.some(f => f.paga) && !item.parcelas.some(p => p.cartaoVinculo && p.pago),
    };
  }
  async lancamentosDisponiveis(contaId: number, search: string, page = 1) {
    // Sem filtro por forma de pagamento, quantidade de parcelas ou período.
    // Itens pagos/gerenciados continuam visíveis com o motivo do impedimento.
    const where: Prisma.LancamentoFinanceiroWhereInput = {
      contaId, tipo: "DESPESA",
      origemSistema: { notIn: ["EMPRESTIMO", "CAIXINHA", "CARTAO"] },
      ...(search.trim() ? { OR: [
        { descricao: { contains: search.trim() } }, { Uid: { contains: search.trim() } },
      ] } : {}),
    };
    const [items, total] = await Promise.all([
      this.db.lancamentoFinanceiro.findMany({
        where,
        include: { recorrencia: true, parcelas: { select: { pago: true, valor: true, ignorado: true, cartaoVinculo: { select: { id: true } } } } },
        take: 15, skip: (page - 1) * 15,
        orderBy: [{ dataLancamento: "desc" }, { id: "desc" }],
      }),
      this.db.lancamentoFinanceiro.count({ where }),
    ]);
    return {
      items: items.map(item => {
        const motivo = impedimentoVinculoCartao(item);
        return {
          id: item.id, Uid: item.Uid, descricao: item.descricao,
          valorTotal: Number(item.valorTotal), dataLancamento: financialDateKey(item.dataLancamento),
          _count: { parcelas: item.parcelas.length },
          parcelasPendentes: item.parcelas.filter(p => !p.pago).length,
          valorPendente: item.parcelas.filter(p => !p.pago).reduce((s, p) => s.plus(p.valor), new Decimal(0)).toNumber(),
          podeVincular: !motivo, motivo,
        };
      }),
      page, total, totalPages: Math.max(1, Math.ceil(total / 15)),
    };
  }
}

async function desvincularLancamentoCartao(tx: Db, contaId: number, lancamentoId: number) {
  let vinculos = await tx.cartaoParcela.findMany({
    where: {
      parcela: { lancamentoId, lancamento: { contaId } },
      fatura: { contaId },
    },
    include: { parcela: true, fatura: { include: { cartao: true } } },
  });
  if (!vinculos.length) fail("Vínculo não encontrado.", 404);
  const card = vinculos[0].fatura.cartao;
  await tx.cartaoCredito.update({
    where: { id: card.id },
    data: { updatedAt: new Date() },
  });
  vinculos = await tx.cartaoParcela.findMany({
    where: { parcela: { lancamentoId, lancamento: { contaId } }, fatura: { contaId } },
    include: { parcela: true, fatura: { include: { cartao: true } } },
  });
  // A condição é verificada novamente após o bloqueio compartilhado com o pagamento.
  if (
    await tx.faturaCartao.count({
      where: { id: { in: vinculos.map((v) => v.faturaId) }, paga: true },
    })
  )
    fail("Não é possível desvincular itens de uma fatura paga.", 409);
  for (const v of vinculos) {
    if (v.parcela.pago)
      fail("Não é possível desvincular parcelas efetivadas.", 409);
    await tx.parcelaFinanceiro.update({
      where: { id: v.parcelaId },
      data: {
        vencimento: v.vencimentoOriginal,
        // Compatibilidade com vínculos antigos que usavam o controle como conta.
        // Vínculos novos nunca alteram a conta escolhida para a parcela.
        ...(v.parcela.contaFinanceira === card.contaControleId
          ? { contaFinanceira: v.contaOriginalId }
          : {}),
      },
    });
    await tx.cartaoParcela.delete({ where: { id: v.id } });
    await tx.faturaCartao.update({
      where: { id: v.faturaId },
      data: { valor: { decrement: v.parcela.valor } },
    });
  }
  return { lancamentoId, cartaoId: card.id };
}

export async function validarLimiteCartao(tx: Db, contaId: number, cartaoId: number, valor: Decimal.Value, confirmacao?: string) {
  const locked = await tx.cartaoCredito.updateMany({ where: { id: cartaoId, contaId, ativo: true, excluidoEm: null }, data: { updatedAt: new Date() } });
  if (locked.count !== 1) fail("Cartão não encontrado ou arquivado.", 404);
  const card = await tx.cartaoCredito.findFirstOrThrow({ where: { id: cartaoId, contaId } });
  const faturas = await tx.faturaCartao.findMany({
    where: { contaId, cartaoId, paga: false },
    include: { parcelas: { select: { pagamentoIndividualId: true, parcela: { select: { valor: true, pago: true } } } } },
  });
  const aviso = avisoLimiteCartao(contaId, card, valor, faturas);
  if (aviso && confirmacao !== aviso.confirmacao) throw new ConfirmacaoLimiteCartaoError(aviso);
}

export async function vincularLancamentoCartao(
  tx: Db,
  contaId: number,
  cartaoId: number,
  lancamentoId: number,
  options?: { dataCompra?: Date; confirmacaoLimiteCartao?: string; recalcular?: boolean },
) {
  const locked = await tx.cartaoCredito.updateMany({
    where: { id: cartaoId, contaId, ativo: true, excluidoEm: null },
    data: { updatedAt: new Date() },
  });
  if (locked.count !== 1) fail("Cartão não encontrado ou arquivado.", 404);
  const card = await tx.cartaoCredito.findFirstOrThrow({
    where: { id: cartaoId, contaId },
  });
  const item = await tx.lancamentoFinanceiro.findFirst({
    where: { id: lancamentoId, contaId },
    include: {
      parcelas: {
        orderBy: [{ numero: "asc" }, { id: "asc" }],
        include: { cartaoVinculo: { include: { fatura: true } } },
      },
      recorrencia: true,
    },
  });
  if (!item) fail("Lançamento não encontrado.", 404);
  if (item.parcelas.some(p => p.cartaoVinculo)) {
    if (item.parcelas.filter(p => !p.pago || p.cartaoVinculo).every(p => p.cartaoVinculo?.fatura.cartaoId === card.id))
      return { lancamentoId, jaVinculado: true };
    fail("O lançamento já está vinculado a um cartão.", 409);
  }
  const impedimento = impedimentoVinculoCartao(item);
  if (impedimento) fail(impedimento);
  if (!item.contasFinanceiroId) fail("Informe a conta financeira do lançamento antes de vincular o cartão.");
  // Cartão é uma relação com a fatura, nunca uma conta financeira de entrada/saída.
  const contas = new Set([item.contasFinanceiroId, ...item.parcelas.filter(p => !p.pago).map(p => p.contaFinanceira ?? item.contasFinanceiroId)]);
  for (const id of contas) await contaOperacional(tx, contaId, id);
  const pendentes = item.parcelas.filter(p => !p.pago);
  if (!options?.recalcular) {
    await validarLimiteCartao(tx, contaId, cartaoId,
      pendentes.reduce((s, p) => s.plus(p.valor), new Decimal(0)), options?.confirmacaoLimiteCartao);
  }
  const quitadas = new Set((await tx.faturaCartao.findMany({
    where: { contaId, cartaoId, paga: true },
    select: { referencia: true },
  })).map(f => f.referencia));
  // O bloqueio do cartão mantém esta lista estável até o fim da transação.
  // Ao pular um ciclo quitado, desloca também os seguintes para não juntar
  // duas parcelas mensais numa só fatura. O vencimento original fica no snapshot.
  // O primeiro vencimento define o ciclo inicial. Ajustar o dia de cada parcela
  // separadamente (25, 26, 25...) pula meses e agrupa parcelas em outra fatura.
  const primeiroVencimento = pendentes[0].vencimento;
  const [anoBase, mesBase] = financialDateKey(primeiroVencimento).split('-').map(Number);
  let adiamento = 0;
  for (const [indice, parcela] of pendentes.entries()) {
    const [anoParcela, mesParcela] = financialDateKey(parcela.vencimento).split('-').map(Number);
    const intervaloMeses = (anoParcela - anoBase) * 12 + mesParcela - mesBase;
    const cicloOriginal = (options?.dataCompra ? cicloFatura : cicloFaturaPorVencimento)(
      options?.dataCompra ?? primeiroVencimento,
      card.diaFechamento,
      card.diaVencimento,
      options?.dataCompra ? indice : intervaloMeses,
    );
    while (quitadas.has(somarMes(cicloOriginal.referencia, adiamento))) adiamento++;
    const ciclo = adiamento
      ? cicloFaturaPorVencimento(cicloOriginal.vencimento, card.diaFechamento, card.diaVencimento, adiamento)
      : cicloOriginal;
    const fatura = await tx.faturaCartao.upsert({
      where: {
        cartaoId_referencia: { cartaoId, referencia: ciclo.referencia },
      },
      create: { contaId, cartaoId, ...ciclo },
      update: { valor: { increment: 0 } },
    });
    if (fatura.paga)
      fail(
        "A fatura foi paga em outra sessão. Recarregue os dados para atualizar os próximos ciclos.",
        409,
      );
    await tx.cartaoParcela.create({
      data: {
        faturaId: fatura.id,
        parcelaId: parcela.id,
        vencimentoOriginal: parcela.vencimento,
        contaOriginalId: parcela.contaFinanceira ?? item.contasFinanceiroId,
      },
    });
    const claim = await tx.parcelaFinanceiro.updateMany({
      where: { id: parcela.id, pago: false, valor: parcela.valor },
      data: { vencimento: diaFinanceiro(dataDaFatura(fatura.vencimento)), formaPagamento: "CREDITO" },
    });
    if (claim.count !== 1) fail("A parcela foi alterada em outra sessão. Recarregue os dados.", 409);
    await tx.faturaCartao.update({
      where: { id: fatura.id },
      data: { valor: { increment: parcela.valor } },
    });
  }
  await tx.lancamentoFinanceiro.update({
    where: { id: item.id },
    data: { formaPagamento: "CREDITO" },
  });
  return { lancamentoId, jaVinculado: false };
}
async function efetivarItens(
  tx: Db,
  contaId: number,
  ids: number[],
  data: Date,
  contaPagamentoId?: number,
) {
  const parcelas = await tx.parcelaFinanceiro.findMany({
    where: { id: { in: ids }, lancamento: { contaId } },
    select: { id: true, pago: true, valor: true, lancamentoId: true, ignorado: true, lancamento: { select: { ignorado: true } } },
  });
  const pendentes = parcelas.filter(p => !p.pago);
  if (pendentes.some(p => p.ignorado || p.lancamento.ignorado)) fail("Reative os lançamentos e parcelas da fatura antes de pagar.");
  for (const parcela of pendentes) {
    const claim = await tx.parcelaFinanceiro.updateMany({
      where: { id: parcela.id, pago: false, lancamento: { contaId } },
      data: {
        pago: true,
        valorPago: parcela.valor,
        dataPagamento: data,
        formaPagamento: "CREDITO",
        ...(contaPagamentoId ? { contaFinanceira: contaPagamentoId } : {}),
      },
    });
    if (claim.count !== 1) fail("A parcela foi alterada em outra sessão. Recarregue os dados.", 409);
  }
  for (const lancamentoId of new Set(parcelas.map((p) => p.lancamentoId))) {
    const pendentes = await tx.parcelaFinanceiro.count({
      where: { lancamentoId, pago: false },
    });
    const pagas = await tx.parcelaFinanceiro.count({
      where: { lancamentoId, pago: true },
    });
    const atualizado = await tx.lancamentoFinanceiro.update({
      where: { id: lancamentoId },
      data: { status: pendentes ? (pagas ? "PARCIAL" : "PENDENTE") : "PAGO" },
    });
    if (atualizado.assinaturaPagarId) {
      const { processarPosPagamentoAssinaturaPagar } = await import('./assinaturasPagarService');
      await processarPosPagamentoAssinaturaPagar(tx, lancamentoId);
    }
  }
  return pendentes.length;
}

export { categoria as categoriaPlanejamento, lancamento as criarMovimentacaoPlanejamento, validarData as validarDataMovimentacaoPlanejamento };
