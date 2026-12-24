import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../../utils/prisma";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { hasPermission } from "../../helpers/userPermission";
import { handleError } from "../../utils/handleError";
import { sendFinanceiroUpdated } from "../../hooks/financeiro/socket";
import {
  carregarSelecao,
  clienteDaConta,
  gerarLinkCobrancaCliente,
  itensCobrancaSelect,
  whereDividasCliente,
} from "../../services/clientes/clienteCobrancaService";
import {
  cobrancaError,
  gerarCobrancaClienteSchema,
  periodoCobrancaSchema,
  selecaoCobrancaSchema,
  saldoParcela,
} from "../../services/clientes/clienteCobrancaPolicy";
import { gerarPdfDividasCliente } from "../../services/clientes/clienteCobrancaPdf";
import { criarPixManual } from "../../services/clientes/clientePixManual";

async function contexto(req: Request) {
  const data = getCustomRequest(req).customData;
  if (!(await hasPermission(data, 2)))
    throw cobrancaError(
      "Sem permissão para consultar valores financeiros.",
      403,
      "financial_access_forbidden",
    );
  const clienteId = z.coerce.number().int().positive().parse(req.params.id);
  return {
    contaId: data.contaId,
    clienteId,
    cliente: await clienteDaConta(data.contaId, clienteId),
  };
}
export async function listarDividasPeriodo(req: Request, res: Response) {
  try {
    const { contaId, clienteId } = await contexto(req);
    const periodo = periodoCobrancaSchema.parse(req.query);
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(100000)
      .default(1)
      .parse(req.query.page);
    const pageSize = z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10)
      .parse(req.query.pageSize);
    const search = z.string().max(200).default("").parse(req.query.search);
    const where = {
      AND: [
        whereDividasCliente(contaId, clienteId, periodo),
        ...(search
          ? [
              {
                OR: [
                  { descricao: { contains: search } },
                  { lancamento: { descricao: { contains: search } } },
                ],
              },
            ]
          : []),
      ],
    };
    const [items, total] = await prisma.$transaction([
      prisma.parcelaFinanceiro.findMany({
        where,
        select: itensCobrancaSelect,
        orderBy: [{ vencimento: "asc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.parcelaFinanceiro.count({ where }),
    ]);
    res.json({
      data: items.map((p) => ({ ...p, valor: saldoParcela(p) })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (error) {
    handleError(res, error);
  }
}
export async function criarLinkPeriodo(req: Request, res: Response) {
  try {
    const { contaId, clienteId } = await contexto(req);
    const input = gerarCobrancaClienteSchema.parse(req.body);
    const data = await gerarLinkCobrancaCliente(contaId, clienteId, input);
    sendFinanceiroUpdated(contaId, { reason: "cliente-cobranca-periodo" });
    res.status(201).json({ data });
  } catch (error) {
    handleError(res, error);
  }
}
export async function exportarDividasPeriodo(req: Request, res: Response) {
  try {
    const { contaId, clienteId, cliente } = await contexto(req);
    const input = selecaoCobrancaSchema.parse(req.body);
    const { parcelas } = await carregarSelecao(contaId, clienteId, input);
    let paymentLink: string | undefined;
    let pixGateway: string | undefined;
    const incluirPixManual = z
      .boolean()
      .default(false)
      .parse(req.body.incluirPixManual);
    if (!incluirPixManual && req.body.cobrancaId) {
      const cobrancaId = z.number().int().positive().parse(req.body.cobrancaId);
      const charge = await prisma.cobrancasFinanceiras.findFirst({
        where: {
          id: cobrancaId,
          contaId,
          OR: [{ Uid: { startsWith: "CCP_" } }, { Uid: { startsWith: "CCL_" } }],
          status: "PENDENTE",
        },
        include: { clienteParcelas: true },
      });
      if (
        !charge ||
        charge.dataVencimento <= new Date() ||
        (!charge.externalLink && !charge.pixCopiaCola) ||
        charge.clienteParcelas.length !== parcelas.length ||
        charge.clienteParcelas.some(
          (p) =>
            !parcelas.some(
              (item) =>
                item.id === p.parcelaId &&
                Number(item.valor) === Number(p.valor),
            ),
        )
      )
        throw cobrancaError(
          "O link não corresponde aos valores atuais da seleção. Exporte sem o link ou atualize a cobrança.",
        );
      paymentLink = charge.externalLink || undefined;
      pixGateway = charge.pixCopiaCola || undefined;
    }
    if (!incluirPixManual && req.body.selecaoChave) {
      const chave = z.string().max(191).parse(req.body.selecaoChave);
      const selecao = await prisma.cobrancaClienteSelecao.findFirst({
        where: { chave, contaId, clienteId, expiraEm: { gt: new Date() } },
      });
      const dados = selecao?.dados as any;
      if (
        !selecao?.paymentLink ||
        !dados ||
        dados.inicio !== input.inicio ||
        dados.fim !== input.fim ||
        dados.parcelas.length !== parcelas.length ||
        dados.parcelas.some(
          (p: any) =>
            !parcelas.some(
              (item) =>
                item.id === p.id && Number(item.valor) === Number(p.valor),
            ),
        )
      )
        throw cobrancaError("O checkout não corresponde à seleção atual.");
      paymentLink = selecao.paymentLink;
    }
    const empresa = await prisma.contas.findUniqueOrThrow({
      where: { id: contaId },
      select: {
        nome: true,
        nomeFantasia: true,
        documento: true,
        email: true,
        telefone: true,
      },
    });
    let pixManual: { chave: string; payload: string } | undefined;
    if (incluirPixManual) {
      const parametros = await prisma.parametrosConta.findUnique({
        where: { contaId },
        select: { chavePix: true },
      });
      pixManual = criarPixManual(
        parametros?.chavePix,
        req.body.chavePixEsperada,
        parcelas.reduce((sum, p) => sum + Math.round(p.valor * 100), 0) / 100,
        empresa.nomeFantasia || empresa.nome,
      );
    }
    const pdf = await gerarPdfDividasCliente({
      empresa: { ...empresa, nome: empresa.nomeFantasia || empresa.nome },
      cliente,
      ...input,
      parcelas,
      paymentLink,
      pixGateway,
      pixManual,
    });
    res
      .type("application/pdf")
      .attachment(
        `valores-cliente-${clienteId}-${input.inicio}-${input.fim}.pdf`,
      )
      .send(pdf);
  } catch (error) {
    handleError(res, error);
  }
}
