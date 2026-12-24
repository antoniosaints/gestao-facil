import type { Request, Response } from "express";
import { z } from "zod";
import QRCode from "qrcode";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { hasPermission } from "../../helpers/userPermission";
import { handleError } from "../../utils/handleError";
import { prisma } from "../../utils/prisma";
import { contextoCobrancaRapida } from "../../services/financeiro/inadimplenciaCobrancaService";
import { cobrancaError, gerarCobrancaClienteSchema, selecaoCobrancaSchema } from "../../services/clientes/clienteCobrancaPolicy";
import { carregarSelecao, gerarLinkCobrancaCliente } from "../../services/clientes/clienteCobrancaService";
import { criarPixManual } from "../../services/clientes/clientePixManual";
import { sendFinanceiroUpdated } from "../../hooks/financeiro/socket";

async function contexto(req: Request) {
  const data = getCustomRequest(req).customData;
  if (!await hasPermission(data, 2)) throw cobrancaError("Sem permissão para consultar o financeiro.", 403);
  const id = z.coerce.number().int().positive().parse(req.params.id);
  return { contaId: data.contaId, ...await contextoCobrancaRapida(data.contaId, id) };
}
export async function getCobrancaRapida(req: Request, res: Response) {
  try { res.json({ data: await contexto(req) }); } catch (error) { handleError(res, error); }
}
export async function gerarPixInadimplencia(req: Request, res: Response) {
  try {
    const ctx = await contexto(req);
    const input = gerarCobrancaClienteSchema.parse(req.body);
    const data = await gerarLinkCobrancaCliente(ctx.contaId, ctx.cliente.id, { ...input, tipo: "PIX" });
    const payload = data.pixCopiaCola!;
    sendFinanceiroUpdated(ctx.contaId, { reason: "inadimplencia-pix-gerado" });
    res.status(201).json({ data: { ...data, payload, qrCode: await QRCode.toDataURL(payload) } });
  } catch (error) { handleError(res, error); }
}
export async function gerarPixManualInadimplencia(req: Request, res: Response) {
  try {
    const ctx = await contexto(req);
    const input = selecaoCobrancaSchema.parse(req.body);
    const { total } = await carregarSelecao(ctx.contaId, ctx.cliente.id, input);
    const empresa = await prisma.contas.findUniqueOrThrow({ where: { id: ctx.contaId }, select: { nome: true, nomeFantasia: true } });
    const pix = criarPixManual(ctx.chavePix, req.body.chavePixEsperada, total, empresa.nomeFantasia || empresa.nome);
    res.json({ data: { ...pix, total, qrCode: await QRCode.toDataURL(pix.payload) } });
  } catch (error) { handleError(res, error); }
}
