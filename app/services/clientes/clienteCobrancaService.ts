import { Prisma } from "../../../generated";
import { prisma } from "../../utils/prisma";
import { parcelaDeContaContabilizada } from "../financeiro/contaFinanceiraCalculosPolicy";
import { assertChargeCreationAllowed } from "../financeiro/financeiroPolicyService";
import type { MercadoPagoService } from "../financeiro/mercadoPagoService";
import {
  buildMercadoPagoChargeReference,
  buildMercadoPagoOperationalWebhookUrl,
} from "../financeiro/mercadoPagoChargeReference";
import { env } from "../../utils/dotenv";
import { registrarEscolhaCheckout } from "./clienteCheckoutPagamento";
import {
  cobrancaError,
  conferirSelecao,
  filtroPeriodo,
  saldoParcela,
  type SelecaoCliente,
} from "./clienteCobrancaPolicy";

export const itensCobrancaSelect = {
  id: true,
  Uid: true,
  numero: true,
  descricao: true,
  valor: true,
  valorPago: true,
  dataPagamento: true,
  formaPagamento: true,
  vencimento: true,
  lancamento: { select: { id: true, Uid: true, descricao: true } },
} satisfies Prisma.ParcelaFinanceiroSelect;

export function whereDividasCliente(
  contaId: number,
  clienteId: number,
  periodo: { inicio: string; fim: string },
): Prisma.ParcelaFinanceiroWhereInput {
  return {
    ...parcelaDeContaContabilizada,
    pago: false,
    ignorado: false,
    valor: { gt: 0 },
    AND: [
      {
        OR: [
          { valorPago: null },
          { valorPago: { lt: prisma.parcelaFinanceiro.fields.valor } },
        ],
      },
    ],
    vencimento: filtroPeriodo(periodo),
    lancamento: { contaId, clienteId, tipo: "RECEITA", ignorado: false },
  };
}
export async function clienteDaConta(
  contaId: number,
  clienteId: number,
  db = prisma,
) {
  const cliente = await db.clientesFornecedores.findFirst({
    where: { id: clienteId, contaId },
    select: { id: true, nome: true, Uid: true, email: true, documento: true },
  });
  if (!cliente)
    throw cobrancaError("Cliente não encontrado.", 404, "cliente_not_found");
  return cliente;
}
export async function carregarSelecao(
  contaId: number,
  clienteId: number,
  selecao: SelecaoCliente,
  db: Prisma.TransactionClient = prisma,
) {
  const parcelas = await db.parcelaFinanceiro.findMany({
    where: {
      ...whereDividasCliente(contaId, clienteId, selecao),
      id: { in: selecao.parcelaIds },
    },
    select: itensCobrancaSelect,
    orderBy: [{ vencimento: "asc" }, { id: "asc" }],
  });
  const saldos = parcelas.map((p) => ({
    ...p,
    valorOriginal: p.valor,
    valor: saldoParcela(p),
  }));
  const total = conferirSelecao(saldos, selecao.parcelaIds);
  return { parcelas: saldos, total };
}

/** A seleção é uma intenção de checkout; não cria cobrança financeira antes da escolha do cliente. */
type Dependencies = {
  db?: typeof prisma;
  assertAllowed?: (contaId: number) => Promise<unknown>;
  moduleActive?: (contaId: number, code: string) => Promise<boolean>;
  gateway?: (
    contaId: number,
  ) => Promise<Pick<MercadoPagoService, "preference"> & Partial<Pick<MercadoPagoService, "payment">>>;
};
export async function gerarLinkCobrancaCliente(
  contaId: number,
  clienteId: number,
  input: SelecaoCliente & { chave: string; tipo?: "PIX" },
  dependencies: Dependencies = {},
) {
  const db = dependencies.db ?? prisma;
  await (dependencies.assertAllowed ?? assertChargeCreationAllowed)(contaId);
  const active =
    dependencies.moduleActive ??
    (async (id: number, code: string) =>
      (await import("../contas/storeModulesService")).contaHasActiveModule(
        id,
        code,
      ));
  if (!(await active(contaId, "mercado-pago")))
    throw cobrancaError(
      "Ative o app Mercado Pago para gerar links.",
      403,
      "mercado_pago_module_inactive",
    );
  const cliente = await clienteDaConta(contaId, clienteId, db);
  const gateway =
    dependencies.gateway ??
    (async (id: number) =>
      (
        await import("../financeiro/tenantMercadoPagoService")
      ).getTenantMercadoPagoService(id));
  const mp = await gateway(contaId);
  const chave = `${contaId}:${input.chave}`;
  const dados = {
    clienteId,
    inicio: input.inicio,
    fim: input.fim,
    parcelaIds: input.parcelaIds,
    ...(input.tipo ? { tipo: input.tipo } : {}),
  };
  const mesmaSelecao = (saved: any) =>
    saved?.clienteId === clienteId &&
    saved.inicio === input.inicio &&
    saved.fim === input.fim &&
    (saved.tipo ?? "LINK") === (input.tipo ?? "LINK") &&
    JSON.stringify(saved.parcelaIds) === JSON.stringify(input.parcelaIds);
  const selecao = await db.$transaction(
    async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT p.id FROM ParcelaFinanceiro p JOIN LancamentoFinanceiro l ON l.id=p.lancamentoId WHERE l.contaId=${contaId} AND p.id IN (${Prisma.join(input.parcelaIds)}) ORDER BY p.id FOR UPDATE`,
      );
      const anterior = await tx.cobrancaClienteSelecao.findUnique({
        where: { chave },
      });
      if (anterior) {
        if (!mesmaSelecao(anterior.dados))
          throw cobrancaError("Esta tentativa pertence a outra seleção.");
        return anterior;
      }
      const { parcelas, total } = await carregarSelecao(
        contaId,
        clienteId,
        input,
        tx,
      );
      const ativa = await tx.cobrancasFinanceiras.findFirst({
        where: {
          contaId,
          status: { in: ["PENDENTE", "EFETIVADO"] },
          OR: [
            { lancamentoId: { in: input.parcelaIds } },
            {
              clienteParcelas: {
                some: { parcelaId: { in: input.parcelaIds } },
              },
            },
          ],
        },
        select: { id: true },
      });
      if (ativa && input.tipo === "PIX") {
        const existente = await tx.cobrancaClienteSelecao.findFirst({
          where: { contaId, clienteId, cobrancaId: ativa.id, expiraEm: { gt: new Date() } },
        });
        if (existente && mesmaSelecao(existente.dados)) return existente;
      }
      if (ativa)
        throw cobrancaError(
          "Há parcelas com cobrança em aberto ou já paga. Consulte a aba Cobranças.",
        );
      const sobrepostas = await tx.cobrancaClienteSelecao.findMany({
        where: {
          contaId,
          clienteId,
          cobrancaId: null,
          expiraEm: { gt: new Date() },
          OR: input.parcelaIds.map((id) => ({
            dados: { path: "$.parcelaIds", array_contains: [id] },
          })),
        },
        take: 2,
      });
      if (sobrepostas.length) {
        if (sobrepostas.length === 1 && mesmaSelecao(sobrepostas[0].dados))
          return sobrepostas[0];
        throw cobrancaError(
          "Há um link de pagamento vigente para parte da seleção. Reutilize a mesma seleção ou aguarde o vencimento.",
        );
      }
      return tx.cobrancaClienteSelecao.create({
        data: {
          chave,
          contaId,
          clienteId,
          expiraEm: new Date(Date.now() + 24 * 60 * 60 * 1000),
          dados: {
            ...dados,
            total,
            parcelas: parcelas.map((p) => ({
              id: p.id,
              valor: p.valor,
              valorOriginal: Number(p.valorOriginal),
              descricao: p.lancamento.descricao,
              valorPagoAnterior: Number(p.valorPago || 0),
              dataPagamentoAnterior: p.dataPagamento?.toISOString() || null,
              formaPagamentoAnterior: p.formaPagamento || null,
            })),
          },
        },
      });
    },
    { isolationLevel: "ReadCommitted", timeout: 15000 },
  );
  const snapshot = selecao.dados as any;
  if (input.tipo === "PIX") {
    const existente = selecao.cobrancaId ? await db.cobrancasFinanceiras.findFirst({
      where: { id: selecao.cobrancaId, contaId, status: "PENDENTE", dataVencimento: { gt: new Date() } },
    }) : null;
    if (existente?.pixCopiaCola) return {
      id: existente.id, selecaoChave: selecao.chave, paymentLink: existente.externalLink || "",
      pixCopiaCola: existente.pixCopiaCola, total: Number(snapshot.total), vencimento: existente.dataVencimento,
    };
    if (selecao.cobrancaId || selecao.expiraEm <= new Date())
      throw cobrancaError("O PIX já foi pago, cancelado ou venceu. Atualize a seleção.");
    const atual = await carregarSelecao(contaId, clienteId, input, db);
    if (atual.total !== Number(snapshot.total) || atual.parcelas.some(p =>
      !snapshot.parcelas.some((saved: any) => saved.id === p.id && Number(saved.valor) === p.valor)))
      throw cobrancaError("Os valores das parcelas mudaram. Atualize a seleção antes de gerar o PIX.");
    const reference = { contaId, chargeUid: `CCL_${selecao.chave.split(":")[1]}`, kind: "pix" as const };
    if (!mp.payment) throw cobrancaError("Gateway PIX indisponível.", 502);
    const payerEmail = cliente.email?.trim() || (await db.parametrosConta.findUnique({
      where: { contaId }, select: { emailAvisos: true },
    }))?.emailAvisos?.trim();
    if (!payerEmail) throw cobrancaError("Cadastre o e-mail do cliente ou o e-mail de avisos da conta para gerar o PIX.", 422);
    const payment = await mp.payment.create({
      requestOptions: { idempotencyKey: selecao.chave.split(":")[1] },
      body: {
        transaction_amount: Number(snapshot.total), payment_method_id: "pix",
        description: `Cobrança de ${snapshot.parcelas.length} parcela(s) - ${cliente.nome}`.slice(0, 200),
        payer: { email: payerEmail },
        external_reference: buildMercadoPagoChargeReference(reference),
        notification_url: buildMercadoPagoOperationalWebhookUrl(env.BASE_URL, reference),
        date_of_expiration: selecao.expiraEm.toISOString(),
      },
    });
    const pix = payment.point_of_interaction?.transaction_data;
    if (!payment.id || !pix?.qr_code || ["rejected", "cancelled"].includes(payment.status || ""))
      throw cobrancaError("O gateway não retornou um PIX válido. Repita a mesma tentativa.", 502, "gateway_charge_failed");
    const id = await db.$transaction(tx => registrarEscolhaCheckout(tx, contaId, reference.chargeUid,
      { ...payment, id: payment.id! }), { isolationLevel: "ReadCommitted", timeout: 15000 });
    return { id, selecaoChave: selecao.chave, paymentLink: pix.ticket_url || "", pixCopiaCola: pix.qr_code,
      total: Number(snapshot.total), vencimento: payment.date_of_expiration ? new Date(payment.date_of_expiration) : selecao.expiraEm };
  }
  if (selecao.cobrancaId || selecao.expiraEm <= new Date())
    throw cobrancaError(
      "O link já foi utilizado ou venceu. Consulte a aba Cobranças.",
    );
  let paymentLink = selecao.paymentLink;
  if (!paymentLink) {
    const reference = {
      contaId,
      chargeUid: `CCL_${selecao.chave.split(":")[1]}`,
      kind: "link" as const,
    };
    const preference = await mp.preference.create({
      requestOptions: { idempotencyKey: selecao.chave.split(":")[1] },
      body: {
        items: snapshot.parcelas.map((p: any) => ({
          id: String(p.id),
          title: String(p.descricao).slice(0, 200),
          quantity: 1,
          unit_price: p.valor,
          currency_id: "BRL",
        })),
        payer: { email: cliente.email || undefined },
        external_reference: buildMercadoPagoChargeReference(reference),
        notification_url: buildMercadoPagoOperationalWebhookUrl(
          env.BASE_URL,
          reference,
        ),
        back_urls: {
          success: `${env.BASE_URL_FRONTEND}/success?success=true`,
          failure: `${env.BASE_URL_FRONTEND}/success?success=false`,
          pending: `${env.BASE_URL_FRONTEND}/success?success=pending`,
        },
        auto_return: "approved",
        expires: true,
        expiration_date_from: new Date(
          selecao.expiraEm.getTime() - 24 * 60 * 60 * 1000,
        ).toISOString(),
        expiration_date_to: selecao.expiraEm.toISOString(),
      },
    });
    if (!preference.id || !preference.init_point)
      throw cobrancaError(
        "O Mercado Pago não retornou o checkout. Repita a mesma seleção.",
        502,
        "gateway_charge_failed",
      );
    paymentLink = preference.init_point;
    await db.cobrancaClienteSelecao.update({
      where: { chave: selecao.chave },
      data: { paymentLink, preferenciaId: String(preference.id) },
    });
  }
  return {
    selecaoChave: selecao.chave,
    paymentLink,
    total: Number(snapshot.total),
    vencimento: selecao.expiraEm,
  };
}
