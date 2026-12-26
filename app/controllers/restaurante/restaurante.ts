import { Prisma } from "../../../generated";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import Decimal from "decimal.js";
import { z } from "zod";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { contaHasActiveModule } from "../../services/contas/storeModulesService";
import { calcularFrete, calcularPrecoUnitario, type SelecaoPreco } from "../../services/restaurante/pricing";
import { buildInitialRestaurantConfig } from "../../services/restaurante/initialConfig";
import { defaultRestaurantWhatsAppSettings, enqueueRestaurantOrderWhatsApp, normalizeRestaurantWhatsAppSettings, type RestaurantWhatsAppEvent } from "../../services/restaurante/whatsappNotifications";
import { validateRestauranteGrupo } from "../../services/restaurante/catalogPolicy";
import { restaurantCatalogGroupsInclude } from "../../services/restaurante/catalogQuery";
import { calculateZoneDeliveryFee, normalizeCep, selectDeliveryZone } from "../../services/restaurante/deliveryZone";
import { cancelRestaurantPendingPixPayment, createRestaurantOnlinePayment, RestaurantPaymentCancellationError, restaurantPaymentAction } from "../../services/restaurante/payment";
import {
  dispatchOrderToProduction,
  ProductionRoutingMissingError,
  syncOrderProductionState,
} from "../../services/restaurante/production";
import { debitRestaurantOrderStock, RestauranteEstoqueError, returnRestaurantOrderStock } from "../../services/restaurante/inventory";
import { canCustomerCancelRestaurantOrder, resolveRestaurantCancellation } from "../../services/restaurante/orderPolicy";
import { claimRestaurantTable, RestaurantTableUnavailableError } from "../../services/restaurante/tableSession";
import { restaurantOnlineOrderingOpen, restaurantOpenNow } from "../../services/restaurante/openingHours";
import { applyCompletedOrderFidelity, availableFidelityRewards, currentFidelityForPhone, publicFidelities, restoreReservedFidelityRewards } from "../../services/restaurante/loyalty";
import { CommerceError } from "../../services/loja/commerceError";
import { sendRestaurantPublicOrderUpdate, sendRestaurantPublicSale, sendRestaurantUpdate } from "../../hooks/restaurante/socket";
import { prisma } from "../../utils/prisma";
import { buildScopedUploadKey, deleteStoredFile, uploadPublicFile } from "../../services/uploads/fileStorageService";
import { downscaleImage } from "../../services/uploads/imageProcessingService";
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import { gerarSkuUnico } from "../../services/produtos/sku";
import { withRestaurantCashOrderNumber } from "../../services/restaurante/cashOrderNumber";
import { normalizeRestaurantPhone } from "../../services/restaurante/customerAuth";
import { findOpenRestaurantCash, RestaurantCashClosedError, requireOpenRestaurantCash } from "./caixa";

const localizacaoSchema = z.object({
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
});

const horarioFuncionamentoSchema = z.object({
  dia: z.enum(["SEGUNDA", "TERCA", "QUARTA", "QUINTA", "SEXTA", "SABADO", "DOMINGO"]),
  ativo: z.boolean().default(false),
  abertura: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Informe a abertura no formato HH:mm"),
  fechamento: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Informe o fechamento no formato HH:mm"),
});

const horariosFuncionamentoSchema = z.array(horarioFuncionamentoSchema).length(7).superRefine((horarios, context) => {
  if (new Set(horarios.map((horario) => horario.dia)).size !== horarios.length) {
    context.addIssue({ code: "custom", message: "Informe cada dia da semana apenas uma vez." });
  }
});

const configuracaoSchema = z.object({
  slug: z.string().trim().min(3).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  nomePublico: z.string().trim().min(2).max(160),
  ativo: z.boolean().default(false),
  aceitarPedidosOnline: z.boolean().optional(),
  pedidosQrDireto: z.boolean().default(false),
  modoFrete: z.enum(["FIXO", "ZONAS"]).default("FIXO"),
  taxaFixa: z.coerce.number().min(0).default(0),
  freteGratisAcima: z.coerce.number().positive().nullable().optional(),
  taxaContingencia: z.coerce.number().min(0).nullable().optional(),
  pedidoMinimo: z.coerce.number().min(0).default(0),
  retiradaAtiva: z.boolean().default(true),
  deliveryAtivo: z.boolean().default(true),
  pagamentoOnlineAtivo: z.boolean().default(false),
  pagamentoNaEntregaAtivo: z.boolean().default(true),
  localizacaoJson: localizacaoSchema.nullable().optional(),
  horariosJson: horariosFuncionamentoSchema.nullable().optional(),
  whatsappNotificacoesInstanciaId: z.coerce.number().int().positive().nullable().optional(),
  whatsappNotificacoesJson: z.record(z.object({
    ativo: z.boolean().default(false),
    mensagem: z.string().trim().min(1).max(2000),
  })).nullable().optional(),
  version: z.coerce.number().int().positive().optional(),
});

function notifyRestaurantOrderWhatsApp(orderId: number, events: RestaurantWhatsAppEvent[]) {
  for (const event of events) void enqueueRestaurantOrderWhatsApp(orderId, event);
}

function restaurantWhatsAppEventsForOrder(order: { status: string; entregaStatus: string }) {
  const events: RestaurantWhatsAppEvent[] = [];
  if (order.status === "EM_PREPARO") events.push("EM_PREPARO");
  if (order.status === "PRONTO") events.push("PRONTO");
  if (order.entregaStatus === "ENTREGUE" || order.status === "CONCLUIDO") events.push("ENTREGUE", "POS_PEDIDO");
  return events;
}

const zonaEntregaSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  cidade: z.string().trim().min(2).max(120).nullable().optional(),
  bairros: z.array(z.string().trim().min(2).max(120)).max(100).default([]),
  cepInicial: z.string().trim().nullable().optional(),
  cepFinal: z.string().trim().nullable().optional(),
  taxa: z.coerce.number().min(0).default(0),
  pedidoMinimo: z.coerce.number().min(0).default(0),
  freteGratisAcima: z.coerce.number().positive().nullable().optional(),
  prioridade: z.coerce.number().int().default(0),
  ativa: z.boolean().default(true),
  version: z.coerce.number().int().positive().optional(),
}).superRefine((data, context) => {
  const start = data.cepInicial ? normalizeCep(data.cepInicial) : "";
  const end = data.cepFinal ? normalizeCep(data.cepFinal) : "";
  if (Boolean(start) !== Boolean(end) || (start && (start.length !== 8 || end.length !== 8))) {
    context.addIssue({ code: "custom", message: "Informe CEP inicial e final com 8 digitos.", path: ["cepInicial"] });
  } else if (start && start > end) {
    context.addIssue({ code: "custom", message: "O CEP inicial nao pode ser maior que o final.", path: ["cepInicial"] });
  }
});

const catalogoSchema = z.object({
  modoCadastro: z.enum(["VINCULAR", "AVULSO", "CRIAR_PRODUTO"]).default("VINCULAR"),
  produtoId: z.coerce.number().int().positive().nullable().optional(),
  categoriaId: z.coerce.number().int().positive().nullable().optional(),
  categoriaSugestaoId: z.coerce.number().int().positive().nullable().optional(),
  preco: z.coerce.number().min(0).max(999999.99).default(0),
  nomePublico: z.string().trim().max(160).nullable().optional(),
  descricao: z.string().trim().max(4000).nullable().optional(),
  imagem: z.string().trim().max(4000).nullable().optional(),
  disponivel: z.boolean().default(true),
  maisPedido: z.boolean().default(false),
  regraPrecoSabores: z.enum(["MAIOR_PRECO", "MEDIA_PROPORCIONAL", "SOMA"]).default("MAIOR_PRECO"),
  disponibilidadeJson: z.unknown().nullable().optional(),
  ordem: z.coerce.number().int().default(0),
  grupoIds: z.array(z.coerce.number().int().positive()).default([]),
  version: z.coerce.number().int().positive().optional(),
});

const catalogoBulkIdsSchema = z.array(z.coerce.number().int().positive()).min(1).max(100);
const catalogoBulkSchema = z.discriminatedUnion("acao", [
  z.object({
    ids: catalogoBulkIdsSchema,
    acao: z.enum(["EXIBIR", "OCULTAR", "DESTACAR", "REMOVER_DESTAQUE", "EXCLUIR"]),
  }),
  z.object({
    ids: catalogoBulkIdsSchema,
    acao: z.literal("ALTERAR_CATEGORIA"),
    categoriaId: z.coerce.number().int().positive(),
  }),
  z.object({
    ids: catalogoBulkIdsSchema,
    acao: z.literal("DEFINIR_CATEGORIA_SUGESTAO"),
    categoriaId: z.coerce.number().int().positive(),
  }),
  z.object({
    ids: catalogoBulkIdsSchema,
    acao: z.literal("ADICIONAR_GRUPOS"),
    grupoIds: z.array(z.coerce.number().int().positive()).min(1).max(100),
  }),
]);

const grupoOpcaoSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  tipo: z.enum(["COMPLEMENTO", "SABOR"]),
  minimo: z.coerce.number().int().min(0).default(0),
  maximo: z.coerce.number().int().min(1).max(100).default(1),
  ativo: z.boolean().default(true),
  opcoes: z.array(z.object({
    produtoId: z.coerce.number().int().positive().nullable().optional(),
    nome: z.string().trim().min(1).max(120),
    precoAdicional: z.coerce.number().min(0).default(0),
    ativo: z.boolean().default(true),
    ordem: z.coerce.number().int().default(0),
  })).min(1).max(100),
});

const enderecoSchema = z.object({
  cep: z.string().transform(normalizeCep).pipe(z.string().length(8)),
  cidade: z.string().trim().min(2).max(120),
  bairro: z.string().trim().min(2).max(120),
  logradouro: z.string().trim().min(2).max(180),
  numero: z.string().trim().min(1).max(30),
  complemento: z.string().trim().max(120).nullable().optional(),
  referencia: z.string().trim().max(180).nullable().optional(),
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
});

const checkoutItensSchema = z.array(z.object({
  catalogoItemId: z.coerce.number().int().positive(),
  quantidade: z.coerce.number().positive().max(999),
  selecaoIds: z.array(z.coerce.number().int().positive()).default([]),
  tamanho: z.string().trim().max(80).optional(),
  observacao: z.string().trim().max(1000).optional(),
})).min(1).max(100);

const checkoutPreviewSchema = z.object({
  origem: z.enum(["RETIRADA", "DELIVERY"]),
  endereco: enderecoSchema.optional(),
  itens: checkoutItensSchema,
  clienteTelefone: z.string().trim().min(8).max(32).optional(),
  fidelidadeProgramaIds: z.array(z.coerce.number().int().positive()).max(20).default([]),
});

const pedidoSchema = checkoutPreviewSchema.extend({
  cliente: z.object({
    nome: z.string().trim().min(2).max(160),
    telefone: z.string().trim().min(8).max(32),
    email: z.string().trim().email().max(190).nullable().optional(),
  }),
  observacao: z.string().trim().max(2000).optional(),
  // NA_ENTREGA continua aceito para não invalidar checkouts iniciados antes
  // desta melhoria. Novos pedidos do cardápio escolhem a forma específica.
  pagamento: z.enum(["NA_ENTREGA", "DINHEIRO", "CREDITO", "DEBITO", "PIX"]).default("NA_ENTREGA"),
  trocoPara: z.coerce.number().positive().max(999999.99).nullable().optional(),
}).superRefine((data, context) => {
  if (data.trocoPara != null && data.pagamento !== "DINHEIRO") {
    context.addIssue({ code: "custom", path: ["trocoPara"], message: "Troco só pode ser informado para pagamento em dinheiro." });
  }
});

function isPaymentOnDelivery(payment: string) {
  return ["NA_ENTREGA", "DINHEIRO", "CREDITO", "DEBITO"].includes(payment);
}

const mesaSchema = z.object({
  nome: z.string().trim().min(1).max(80),
  ativa: z.boolean().default(true),
  version: z.coerce.number().int().positive().optional(),
});

const abrirMesaSchema = z.object({
  pessoas: z.coerce.number().int().min(1).max(99).default(1),
  clienteNome: z.string().trim().max(160).nullable().optional(),
  observacao: z.string().trim().max(2000).nullable().optional(),
});

const pedidoInternoSchema = z.object({
  itens: checkoutItensSchema,
  observacao: z.string().trim().max(2000).nullable().optional(),
});

const pedidoManualSchema = pedidoInternoSchema.extend({
  clienteId: z.coerce.number().int().positive().nullable().optional(),
  clienteNome: z.string().trim().max(160).nullable().optional(),
  clienteTelefone: z.string().trim().max(32).nullable().optional(),
});

const pedidoClienteEdicaoSchema = z.object({
  clienteNome: z.string().trim().max(160).nullable().optional(),
  clienteTelefone: z.string().trim().max(32).nullable().optional(),
  clienteEmail: z.string().trim().email().max(190).nullable().optional(),
  version: z.coerce.number().int().positive(),
});

const pedidoItensEdicaoSchema = pedidoInternoSchema.extend({
  version: z.coerce.number().int().positive(),
});

const pontoProducaoSchema = z.object({
  nome: z.string().trim().min(2).max(100),
  cor: z.string().trim().min(2).max(30).default("orange"),
  ativo: z.boolean().default(true),
  ordem: z.coerce.number().int().default(0),
  categoriaIds: z.array(z.coerce.number().int().positive()).default([]),
  version: z.coerce.number().int().positive().optional(),
});

const ticketTransitions: Record<string, string[]> = {
  PENDENTE: ["PREPARANDO"],
  PREPARANDO: ["PRONTO"],
  PRONTO: ["ENTREGUE"],
  ENTREGUE: [],
};

const transitions: Record<string, string[]> = {
  RECEBIDO: ["CONFIRMADO", "CANCELADO"],
  CONFIRMADO: ["EM_PREPARO", "CANCELADO"],
  EM_PREPARO: ["PRONTO", "CANCELADO"],
  PRONTO: ["CONCLUIDO", "CANCELADO"],
  CONCLUIDO: [],
  CANCELADO: [],
};
const cancellableDeliveryStatuses = new Set(["AGUARDANDO_DESPACHO", "OFERTADA", "ATRIBUIDA", "RETIRADA", "EM_ROTA"]);

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Identificador técnico único. O número que o cliente vê é calculado pelo caixa aberto.
function createInternalOrderCode() {
  return `M${Date.now().toString(36).slice(-7).toUpperCase()}${randomBytes(2).toString("hex").toUpperCase()}`;
}

async function reconcileSettledTableOrders(contaId: number) {
  const pendingOrders = await prisma.restaurantePedido.findMany({
    where: {
      contaId,
      origem: "MESA",
      status: { notIn: ["CONCLUIDO", "CANCELADO"] },
      ComandaOperacao: { is: { status: "FATURADA" } },
    },
    select: { id: true, codigo: true },
  });
  if (!pendingOrders.length) return [];

  const now = new Date();
  const orderIds = pendingOrders.map((order) => order.id);
  await prisma.$transaction(async (tx) => {
    for (const order of pendingOrders) {
      await tx.restaurantePedido.update({
        where: { id: order.id },
        data: {
          status: "CONCLUIDO",
          producaoStatus: "ENTREGUE",
          concluidoAt: now,
          version: { increment: 1 },
          ...( /^\d+$/.test(order.codigo) ? { codigo: createInternalOrderCode() } : {}),
        },
      });
    }
    await tx.restauranteTicketProducao.updateMany({
      where: { contaId, pedidoId: { in: orderIds }, status: { not: "ENTREGUE" } },
      data: { status: "ENTREGUE", entregueAt: now, version: { increment: 1 } },
    });
    await tx.restauranteTrabalhoImpressao.updateMany({
      where: { contaId, status: "PENDENTE", Ticket: { pedidoId: { in: orderIds } } },
      data: { status: "CANCELADO" },
    });
  });
  return orderIds;
}

function requestId(req: Request) {
  return String(req.headers["x-request-id"] || randomUUID());
}

function ok(req: Request, res: Response, data: unknown, status = 200, meta?: unknown) {
  return res.status(status).json({ data, ...(meta ? { meta } : {}), requestId: requestId(req) });
}

function fail(req: Request, res: Response, status: number, code: string, message: string, details?: unknown) {
  return res.status(status).json({ error: { code, message, ...(details ? { details } : {}), requestId: requestId(req) } });
}

function validationFailure(req: Request, res: Response, error: z.ZodError) {
  return fail(req, res, 422, "validation_error", "Dados invalidos.", error.flatten());
}

function notifyRestaurant(contaId: number, event: "pedido" | "mesas" | "kds" | "impressao", body?: unknown) {
  try {
    sendRestaurantUpdate(contaId, event, body);
    if (event === "pedido" && Number.isInteger(Number((body as any)?.pedidoId))) {
      sendRestaurantPublicOrderUpdate(Number((body as any).pedidoId), body);
    }
  } catch {
    // O banco permanece como fonte de verdade quando o Socket.IO ainda nao foi inicializado.
  }
}

export class CheckoutError extends Error {
  constructor(public code: string, message: string, public status = 422) {
    super(message);
  }
}

export async function calculatePublicCheckout(
  config: any,
  input: z.infer<typeof checkoutPreviewSchema>,
  enforceMinimum = false,
  enforceBusinessHours = true,
  enforceOnlineOrderingAvailability = false,
) {
  if (enforceBusinessHours) {
    const operation = enforceOnlineOrderingAvailability
      ? restaurantOnlineOrderingOpen(config)
      : restaurantOpenNow(config.horariosJson);
    if (!operation.aberto) throw new CheckoutError("restaurant_closed", operation.mensagem);
  }
  if (input.origem === "RETIRADA" && !config.retiradaAtiva) {
    throw new CheckoutError("pickup_unavailable", "A retirada esta indisponivel.");
  }
  if (input.origem === "DELIVERY" && !config.deliveryAtivo) {
    throw new CheckoutError("delivery_unavailable", "O delivery esta indisponivel.");
  }
  if (input.origem === "DELIVERY" && !input.endereco) {
    throw new CheckoutError("address_required", "Informe o endereco para calcular a entrega.");
  }

  const ids = input.itens.map((item) => item.catalogoItemId);
  const catalogCandidates = await prisma.restauranteCatalogoItem.findMany({
    where: { contaId: config.contaId, id: { in: ids }, disponivel: true },
    include: {
      Produto: true,
      grupos: {
        where: { Grupo: { ativo: true } },
        include: { Grupo: { include: { opcoes: { where: { ativo: true } } } } },
      },
    },
  });
  const catalog = catalogCandidates.filter((item) => !item.Produto || (
    item.Produto.status === "ATIVO"
    && (!item.Produto.controlaEstoque || Number(item.Produto.estoque) > 0)
  ));
  if (catalog.length !== new Set(ids).size) {
    throw new CheckoutError("item_unavailable", "Um ou mais itens estao indisponiveis.");
  }

  const byId = new Map(catalog.map((item) => [item.id, item]));
  const snapshots: any[] = [];
  let subtotal = new Decimal(0);
  for (const requested of input.itens) {
    const item = byId.get(requested.catalogoItemId)!;
    const selected = item.grupos.flatMap((link) =>
      link.Grupo.opcoes
        .filter((option) => requested.selecaoIds.includes(option.id))
        .map((option) => ({ option, group: link.Grupo })),
    );
    for (const link of item.grupos) {
      const count = selected.filter(({ group }) => group.id === link.Grupo.id).length;
      if (count < link.Grupo.minimo || count > link.Grupo.maximo) {
        throw new CheckoutError(
          "invalid_selection_count",
          `O grupo ${link.Grupo.nome} exige entre ${link.Grupo.minimo} e ${link.Grupo.maximo} escolhas.`,
        );
      }
    }
    if (selected.length !== new Set(requested.selecaoIds).size) {
      throw new CheckoutError("invalid_selection", "Uma selecao nao pertence ao item informado.");
    }
    const selections: Array<SelecaoPreco & { produtoId: number | null }> = selected.map(({ option, group }) => ({
      grupoId: group.id,
      grupoNome: group.nome,
      tipo: group.tipo,
      nome: option.nome,
      precoAdicional: option.precoAdicional.toString(),
      produtoId: option.produtoId,
    }));
    const unit = calcularPrecoUnitario((item.Produto?.preco || item.preco).toString(), selections, item.regraPrecoSabores);
    const line = unit.mul(requested.quantidade).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    subtotal = subtotal.plus(line);
    snapshots.push({ requested, item, selections, unit, line });
  }

  let frete = new Decimal(0);
  let zone: any = null;
  if (input.origem === "DELIVERY") {
    if (config.modoFrete === "ZONAS") {
      const zones = await prisma.restauranteZonaEntrega.findMany({
        where: { contaId: config.contaId, ativa: true },
        orderBy: [{ prioridade: "desc" }, { id: "asc" }],
      });
      const selectedZone = selectDeliveryZone(
        zones.map((item) => ({
          id: item.id,
          nome: item.nome,
          cidade: item.cidade,
          bairros: Array.isArray(item.bairrosJson) ? item.bairrosJson.filter((value): value is string => typeof value === "string") : [],
          cepInicial: item.cepInicial,
          cepFinal: item.cepFinal,
          taxa: item.taxa.toString(),
          pedidoMinimo: item.pedidoMinimo.toString(),
          freteGratisAcima: item.freteGratisAcima?.toString(),
          prioridade: item.prioridade,
        })),
        input.endereco!,
      );
      if (!selectedZone) {
        if (config.taxaContingencia == null) {
          throw new CheckoutError("delivery_area_unavailable", "O endereco informado esta fora da area de entrega.");
        }
        frete = calcularFrete({ subtotal, taxaFixa: config.taxaContingencia.toString(), freteGratisAcima: null });
        zone = { tipo: "CONTINGENCIA", nome: "Taxa de contingencia", taxa: frete.toString(), pedidoMinimo: "0" };
      } else {
        frete = calculateZoneDeliveryFee(selectedZone, subtotal);
        zone = {
          id: selectedZone.id,
          tipo: "ZONA",
          nome: selectedZone.nome,
          taxa: new Decimal(selectedZone.taxa).toFixed(2),
          pedidoMinimo: new Decimal(selectedZone.pedidoMinimo).toFixed(2),
          freteGratisAcima: selectedZone.freteGratisAcima == null ? null : new Decimal(selectedZone.freteGratisAcima).toFixed(2),
        };
      }
    } else {
      frete = calcularFrete({
        subtotal,
        taxaFixa: config.taxaFixa.toString(),
        freteGratisAcima: config.freteGratisAcima?.toString(),
      });
      zone = { tipo: "FIXO", nome: "Entrega", taxa: frete.toString(), pedidoMinimo: "0" };
    }
  }

  const zoneMinimum = zone?.pedidoMinimo ? new Decimal(zone.pedidoMinimo) : new Decimal(0);
  const minimumOrder = Decimal.max(new Decimal(config.pedidoMinimo), zoneMinimum);
  const minimumReached = subtotal.greaterThanOrEqualTo(minimumOrder);
  if (enforceMinimum && !minimumReached) {
    throw new CheckoutError("minimum_order_not_reached", `Pedido minimo de R$ ${minimumOrder.toFixed(2)}.`);
  }

  return {
    subtotal: subtotal.toFixed(2),
    frete: frete.toFixed(2),
    total: subtotal.plus(frete).toFixed(2),
    minimumOrder: minimumOrder.toFixed(2),
    minimumReached,
    zone,
    snapshots,
  };
}

async function publicConfig(slug: string) {
  const config = await prisma.restauranteConfig.findUnique({
    where: { slug },
    include: {
      Conta: {
        select: {
          profile: true,
          ParametrosConta: { select: { temaPersonalizado: true }, take: 1 },
        },
      },
    },
  });
  if (!config || !config.ativo || !(await contaHasActiveModule(config.contaId, "restaurante-delivery"))) return null;
  return config;
}

export async function getConfig(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const current = await prisma.restauranteConfig.findUnique({ where: { contaId } });
  if (current) return ok(req, res, current);

  const conta = await prisma.contas.findUniqueOrThrow({
    where: { id: contaId },
    select: { id: true, nome: true, nomeFantasia: true },
  });
  return ok(req, res, buildInitialRestaurantConfig(conta));
}

export async function saveConfig(req: Request, res: Response) {
  const parsed = configuracaoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  const current = await prisma.restauranteConfig.findUnique({ where: { contaId } });
  if (current && parsed.data.version && current.version !== parsed.data.version) {
    return fail(req, res, 409, "version_conflict", "A configuracao foi alterada em outra sessao.");
  }
  // O recebimento de pedidos online possui um controle operacional próprio.
  // Não o sobrescrevemos ao salvar as demais configurações da página.
  const { version: _version, aceitarPedidosOnline: _aceitarPedidosOnline, ...data } = parsed.data;
  const whatsappNotificacoesJson = normalizeRestaurantWhatsAppSettings(data.whatsappNotificacoesJson || defaultRestaurantWhatsAppSettings());
  const notificacoesAtivas = Object.values(whatsappNotificacoesJson).some((item) => item.ativo);
  if (data.whatsappNotificacoesInstanciaId) {
    const instance = await prisma.whatsAppInstancia.findFirst({
      where: { id: data.whatsappNotificacoesInstanciaId, contaId, ativo: true },
      select: { id: true },
    });
    if (!instance) return fail(req, res, 422, "whatsapp_instance_invalid", "A instância selecionada não está ativa nesta conta.");
  }
  if (notificacoesAtivas) {
    if (!(await contaHasActiveModule(contaId, "whatsapp"))) {
      return fail(req, res, 422, "whatsapp_module_inactive", "Ative o módulo WhatsApp para enviar mensagens do restaurante.");
    }
    if (!data.whatsappNotificacoesInstanciaId) {
      return fail(req, res, 422, "whatsapp_instance_required", "Selecione a instância responsável pelas mensagens do restaurante.");
    }
  }
  const saved = current
    ? await prisma.restauranteConfig.update({ where: { contaId }, data: { ...data, localizacaoJson: data.localizacaoJson as any, horariosJson: data.horariosJson as any, whatsappNotificacoesJson: whatsappNotificacoesJson as any, version: { increment: 1 } } })
    : await prisma.restauranteConfig.create({ data: { ...data, localizacaoJson: data.localizacaoJson as any, horariosJson: data.horariosJson as any, whatsappNotificacoesJson: whatsappNotificacoesJson as any, contaId } });
  return ok(req, res, saved, current ? 200 : 201);
}

export async function listCatalog(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const page = Math.max(Number(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const where = { contaId };
  const [items, total] = await Promise.all([
    prisma.restauranteCatalogoItem.findMany({
      where, skip: (page - 1) * limit, take: limit, orderBy: [{ ordem: "asc" }, { id: "desc" }],
      include: {
        Categoria: { select: { id: true, nome: true } },
        Produto: {
          select: {
            nome: true, preco: true, estoque: true, imagem: true,
            ProdutoBase: { select: { categoriaId: true, Categoria: { select: { id: true, nome: true } } } },
          },
        },
        grupos: restaurantCatalogGroupsInclude,
      },
    }),
    prisma.restauranteCatalogoItem.count({ where }),
  ]);
  return ok(req, res, items, 200, { page, limit, total, pages: Math.ceil(total / limit) });
}

export async function listCatalogProducts(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const products = await prisma.produto.findMany({
    where: {
      contaId,
      status: "ATIVO",
      ...(search ? { nome: { contains: search } } : {}),
    },
    take: 100,
    orderBy: [{ nome: "asc" }, { nomeVariante: "asc" }],
    select: {
      id: true, nome: true, nomeVariante: true, preco: true, estoque: true, imagem: true,
      ProdutoBase: { select: { categoriaId: true, Categoria: { select: { id: true, nome: true } } } },
    },
  });
  return ok(req, res, products);
}

export async function listOptionGroups(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const groups = await prisma.restauranteGrupoOpcao.findMany({
    where: { contaId },
    orderBy: [{ ativo: "desc" }, { tipo: "asc" }, { nome: "asc" }],
    include: { opcoes: { orderBy: [{ ordem: "asc" }, { id: "asc" }] }, _count: { select: { itens: true } } },
  });
  return ok(req, res, groups);
}

export async function saveOptionGroup(req: Request, res: Response) {
  const parsed = grupoOpcaoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const policyErrors = validateRestauranteGrupo(parsed.data);
  if (policyErrors.length) return fail(req, res, 422, "invalid_option_group", "Revise as regras do grupo.", policyErrors);

  const { contaId } = getCustomRequest(req).customData;
  const id = Number(req.params.id || 0);
  const existing = id
    ? await prisma.restauranteGrupoOpcao.findFirst({ where: { id, contaId }, select: { id: true } })
    : null;
  if (id && !existing) return fail(req, res, 404, "option_group_not_found", "Grupo nao encontrado.");

  const productIds = parsed.data.opcoes.flatMap((option) => option.produtoId ? [option.produtoId] : []);
  if (productIds.length) {
    const products = await prisma.produto.count({
      where: { contaId, status: "ATIVO", id: { in: [...new Set(productIds)] } },
    });
    if (products !== new Set(productIds).size) {
      return fail(req, res, 422, "invalid_option_products", "Um ou mais produtos das opcoes nao pertencem a esta conta.");
    }
  }

  const { opcoes, ...groupData } = parsed.data;
  const saved = await prisma.$transaction(async (tx) => {
    const group = existing
      ? await tx.restauranteGrupoOpcao.update({ where: { id: existing.id }, data: groupData })
      : await tx.restauranteGrupoOpcao.create({ data: { ...groupData, contaId } });
    if (existing) await tx.restauranteOpcao.deleteMany({ where: { grupoId: group.id } });
    await tx.restauranteOpcao.createMany({
      data: opcoes.map((option) => ({
        grupoId: group.id,
        produtoId: option.produtoId,
        nome: option.nome,
        precoAdicional: option.precoAdicional,
        ativo: option.ativo,
        ordem: option.ordem,
      })),
    });
    return tx.restauranteGrupoOpcao.findUniqueOrThrow({
      where: { id: group.id },
      include: { opcoes: { orderBy: [{ ordem: "asc" }, { id: "asc" }] }, _count: { select: { itens: true } } },
    });
  });
  return ok(req, res, saved, existing ? 200 : 201);
}

export async function saveCatalogItem(req: Request, res: Response) {
  const parsed = catalogoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  let produto = parsed.data.produtoId
    ? await prisma.produto.findFirst({
      where: { id: parsed.data.produtoId, contaId, status: "ATIVO" },
      include: {
        ProdutoBase: { select: { categoriaId: true, Categoria: { select: { id: true, nome: true } } } },
      },
    })
    : null;
  if (parsed.data.modoCadastro === "VINCULAR" && !produto) return fail(req, res, 404, "produto_not_found", "Selecione um produto ativo desta conta.");
  if (["AVULSO", "CRIAR_PRODUTO"].includes(parsed.data.modoCadastro) && !parsed.data.nomePublico?.trim()) {
    return fail(req, res, 422, "catalog_name_required", "Informe o nome do item do cardapio.");
  }
  const categoryId = parsed.data.categoriaId || produto?.ProdutoBase?.categoriaId || null;
  if (!categoryId) {
    return fail(req, res, 422, "catalog_category_required", "Selecione a categoria do item.");
  }
  const category = await prisma.produtoCategoria.findFirst({ where: { id: categoryId, contaId }, select: { id: true, nome: true } });
  if (!category) {
    return fail(req, res, 422, "catalog_category_not_found", "Selecione uma categoria válida desta conta.");
  }
  if (parsed.data.categoriaSugestaoId) {
    const suggestedCategory = await prisma.produtoCategoria.findFirst({
      where: { id: parsed.data.categoriaSugestaoId, contaId },
      select: { id: true },
    });
    if (!suggestedCategory) {
      return fail(req, res, 422, "suggestion_category_not_found", "Selecione uma categoria de sugestão válida desta conta.");
    }
  }
  const groups = parsed.data.grupoIds.length
    ? await prisma.restauranteGrupoOpcao.findMany({ where: { contaId, id: { in: parsed.data.grupoIds } }, select: { id: true } })
    : [];
  if (groups.length !== new Set(parsed.data.grupoIds).size) return fail(req, res, 422, "invalid_groups", "Um ou mais grupos nao pertencem a esta conta.");
  const id = Number(req.params.id || 0);
  const existing = id ? await prisma.restauranteCatalogoItem.findFirst({ where: { id, contaId } }) : null;
  if (id && !existing) return fail(req, res, 404, "catalog_item_not_found", "Item de cardapio nao encontrado.");
  if (existing && parsed.data.version && existing.version !== parsed.data.version) {
    return fail(req, res, 409, "version_conflict", "O item foi alterado em outra sessao.");
  }
  const { grupoIds, version: _version, modoCadastro, produtoId: _produtoId, categoriaId: _categoriaId, ...data } = parsed.data;
  const item = await prisma.$transaction(async (tx) => {
    if (modoCadastro === "CRIAR_PRODUTO" && !produto) {
      const nomeProduto = data.nomePublico!.trim();
      const produtoBase = await tx.produtoBase.create({
        data: {
          contaId,
          Uid: gerarIdUnicoComMetaFinal("PB"),
          nome: nomeProduto,
          descricao: data.descricao || null,
          categoriaId: category!.id,
        },
      });
      const codigo = await gerarSkuUnico(tx, contaId, nomeProduto, "Padrão");
      produto = await tx.produto.create({
        data: {
          contaId,
          produtoBaseId: produtoBase.id,
          Uid: gerarIdUnicoComMetaFinal("PRO"),
          codigo,
          nome: nomeProduto,
          nomeVariante: "Padrão",
          ehPadrao: true,
          descricao: data.descricao || null,
          imagem: data.imagem || null,
          preco: data.preco,
          estoque: 0,
          minimo: 0,
          controlaEstoque: false,
          producaoLocal: true,
          entradas: true,
          saidas: true,
          mostrarNoPdv: false,
          mostrarNoCatalogo: false,
          materiaPrima: false,
          categoria: category!.nome,
        },
        include: {
          ProdutoBase: { select: { categoriaId: true, Categoria: { select: { id: true, nome: true } } } },
        },
      });
    }
    const resolvedProdutoId = modoCadastro === "AVULSO" ? null : produto?.id || null;
    const resolvedPrice = produto ? produto.preco : data.preco;
    const persisted = {
      ...data,
      produtoId: resolvedProdutoId,
      categoriaId: category.id,
      preco: resolvedPrice,
      disponibilidadeJson: data.disponibilidadeJson as any,
    };
    const saved = existing
      ? await tx.restauranteCatalogoItem.update({ where: { id: existing.id }, data: { ...persisted, version: { increment: 1 } } })
      : await tx.restauranteCatalogoItem.create({ data: { ...persisted, contaId } });
    await tx.restauranteCatalogoItemGrupo.deleteMany({ where: { itemId: saved.id } });
    if (grupoIds.length) await tx.restauranteCatalogoItemGrupo.createMany({ data: grupoIds.map((grupoId, ordem) => ({ itemId: saved.id, grupoId, ordem })) });
    return saved;
  });
  return ok(req, res, item, existing ? 200 : 201);
}

export async function bulkCatalogItems(req: Request, res: Response) {
  const parsed = catalogoBulkSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  const ids = [...new Set(parsed.data.ids)];
  const where = { contaId, id: { in: ids } };
  const existing = await prisma.restauranteCatalogoItem.count({ where });
  if (existing !== ids.length) {
    return fail(req, res, 422, "catalog_items_invalid", "Um ou mais itens não pertencem a esta conta.");
  }

  if (parsed.data.acao === "EXCLUIR") {
    const images = await prisma.restauranteCatalogoItem.findMany({ where, select: { imagem: true } });
    const result = await prisma.restauranteCatalogoItem.deleteMany({ where });
    await Promise.all(images.flatMap((item) => item.imagem ? [deleteStoredFile(item.imagem).catch(() => undefined)] : []));
    return ok(req, res, { affected: result.count, acao: parsed.data.acao });
  }

  if (parsed.data.acao === "ALTERAR_CATEGORIA" || parsed.data.acao === "DEFINIR_CATEGORIA_SUGESTAO") {
    const category = await prisma.produtoCategoria.findFirst({
      where: { id: parsed.data.categoriaId, contaId },
      select: { id: true },
    });
    if (!category) return fail(req, res, 422, "catalog_category_not_found", "Selecione uma categoria válida desta conta.");
    const data = parsed.data.acao === "ALTERAR_CATEGORIA"
      ? { categoriaId: category.id, version: { increment: 1 } }
      : { categoriaSugestaoId: category.id, version: { increment: 1 } };
    const result = await prisma.restauranteCatalogoItem.updateMany({ where, data });
    return ok(req, res, { affected: result.count, acao: parsed.data.acao });
  }

  if (parsed.data.acao === "ADICIONAR_GRUPOS") {
    const groupIds = [...new Set(parsed.data.grupoIds)];
    const groupCount = await prisma.restauranteGrupoOpcao.count({ where: { contaId, id: { in: groupIds } } });
    if (groupCount !== groupIds.length) return fail(req, res, 422, "invalid_groups", "Um ou mais grupos não pertencem a esta conta.");

    const result = await prisma.$transaction(async (tx) => {
      const links = await tx.restauranteCatalogoItemGrupo.findMany({
        where: { itemId: { in: ids } },
        select: { itemId: true, grupoId: true, ordem: true },
      });
      const linksByItem = new Map<number, Array<{ grupoId: number; ordem: number }>>();
      for (const link of links) {
        const itemLinks = linksByItem.get(link.itemId) || [];
        itemLinks.push(link);
        linksByItem.set(link.itemId, itemLinks);
      }
      const newLinks = ids.flatMap((itemId) => {
        const itemLinks = linksByItem.get(itemId) || [];
        const attachedGroupIds = new Set(itemLinks.map((link) => link.grupoId));
        let ordem = itemLinks.reduce((highest, link) => Math.max(highest, link.ordem), -1) + 1;
        return groupIds
          .filter((groupId) => !attachedGroupIds.has(groupId))
          .map((grupoId) => ({ itemId, grupoId, ordem: ordem++ }));
      });
      if (newLinks.length) await tx.restauranteCatalogoItemGrupo.createMany({ data: newLinks });
      return tx.restauranteCatalogoItem.updateMany({ where, data: { version: { increment: 1 } } });
    });
    return ok(req, res, { affected: result.count, acao: parsed.data.acao });
  }

  const data = parsed.data.acao === "EXIBIR"
    ? { disponivel: true, version: { increment: 1 } }
    : parsed.data.acao === "OCULTAR"
      ? { disponivel: false, version: { increment: 1 } }
      : parsed.data.acao === "DESTACAR"
        ? { maisPedido: true, version: { increment: 1 } }
        : { maisPedido: false, version: { increment: 1 } };
  const result = await prisma.restauranteCatalogoItem.updateMany({ where, data });
  return ok(req, res, { affected: result.count, acao: parsed.data.acao });
}

export async function listDeliveryZones(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const zones = await prisma.restauranteZonaEntrega.findMany({
    where: { contaId },
    orderBy: [{ prioridade: "desc" }, { nome: "asc" }],
  });
  return ok(req, res, zones.map((zone) => ({
    ...zone,
    bairros: Array.isArray(zone.bairrosJson) ? zone.bairrosJson : [],
  })));
}

export async function saveDeliveryZone(req: Request, res: Response) {
  const parsed = zonaEntregaSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  const id = Number(req.params.id || 0);
  const current = id
    ? await prisma.restauranteZonaEntrega.findFirst({ where: { id, contaId } })
    : null;
  if (id && !current) return fail(req, res, 404, "delivery_zone_not_found", "Zona de entrega nao encontrada.");
  if (current && parsed.data.version && current.version !== parsed.data.version) {
    return fail(req, res, 409, "version_conflict", "A zona foi alterada em outra sessao.");
  }
  const { bairros, version: _version, cepInicial, cepFinal, cidade, ...data } = parsed.data;
  const normalized = {
    ...data,
    cidade: cidade?.trim() || null,
    bairrosJson: [...new Set(bairros.map((item) => item.trim()).filter(Boolean))],
    cepInicial: cepInicial ? normalizeCep(cepInicial) : null,
    cepFinal: cepFinal ? normalizeCep(cepFinal) : null,
  };
  try {
    const saved = current
      ? await prisma.restauranteZonaEntrega.update({
          where: { id: current.id },
          data: { ...normalized, version: { increment: 1 } },
        })
      : await prisma.restauranteZonaEntrega.create({ data: { ...normalized, contaId } });
    return ok(req, res, { ...saved, bairros: saved.bairrosJson }, current ? 200 : 201);
  } catch (error: any) {
    if (error?.code === "P2002") return fail(req, res, 409, "delivery_zone_name_conflict", "Ja existe uma zona com este nome.");
    throw error;
  }
}

export async function listOrders(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const reconciledOrderIds = await reconcileSettledTableOrders(contaId);
  for (const pedidoId of reconciledOrderIds) {
    notifyRestaurant(contaId, "pedido", { pedidoId });
    notifyRestaurant(contaId, "kds", { pedidoId });
    notifyRestaurant(contaId, "impressao", { pedidoId });
  }
  const page = Math.max(Number(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
  const statusRaw = typeof req.query.status === "string" ? req.query.status : "";
  const allowedStatuses = ["RECEBIDO", "CONFIRMADO", "EM_PREPARO", "PRONTO", "CONCLUIDO", "CANCELADO"];
  const statuses = [...new Set(statusRaw.split(",").map((item) => item.trim()).filter(Boolean))];
  if (statuses.some((status) => !allowedStatuses.includes(status))) {
    return fail(req, res, 422, "invalid_status", "Um ou mais status informados são inválidos.");
  }
  const inicioRaw = typeof req.query.inicio === "string" ? req.query.inicio : undefined;
  const fimRaw = typeof req.query.fim === "string" ? req.query.fim : undefined;
  const inicio = inicioRaw ? new Date(inicioRaw) : undefined;
  const fim = fimRaw ? new Date(fimRaw) : undefined;
  if ((inicio && Number.isNaN(inicio.getTime())) || (fim && Number.isNaN(fim.getTime()))) {
    return fail(req, res, 422, "invalid_period", "O período informado é inválido.");
  }
  if (inicio && fim && inicio > fim) {
    return fail(req, res, 422, "invalid_period", "A data inicial deve ser anterior à data final.");
  }
  const where: any = {
    contaId,
    ...(statuses.length ? { status: { in: statuses } } : {}),
    ...(inicio || fim ? { createdAt: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } } : {}),
  };
  const [items, total, config] = await Promise.all([
    prisma.restaurantePedido.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        itens: true,
        Mesa: true,
        tickets: { select: { id: true, pontoId: true } },
        Entrega: { include: { Entregador: { include: { Usuario: { select: { nome: true } } } } } },
      },
    }),
    prisma.restaurantePedido.count({ where }),
    prisma.restauranteConfig.findUnique({ where: { contaId }, select: { localizacaoJson: true } }),
  ]);
  return ok(req, res, await withRestaurantCashOrderNumber(prisma, items), 200, { page, limit, total, pages: Math.ceil(total / limit), localizacaoEmpresa: config?.localizacaoJson || null });
}

export async function getOrder(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(req, res, 404, "order_not_found", "Pedido nao encontrado.");

  const order = await prisma.restaurantePedido.findFirst({
    where: { id, contaId },
    include: {
      itens: true,
      Mesa: true,
      tickets: { select: { id: true, pontoId: true } },
      Entrega: { include: { Entregador: { include: { Usuario: { select: { nome: true } } } } } },
    },
  });
  if (!order) return fail(req, res, 404, "order_not_found", "Pedido nao encontrado.");
  return ok(req, res, (await withRestaurantCashOrderNumber(prisma, [order]))[0]);
}

export async function transitionOrder(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const nextStatus = String(req.body?.status || "");
  const version = Number(req.body?.version);
  const order = await prisma.restaurantePedido.findFirst({ where: { id: Number(req.params.id), contaId } });
  if (!order) return fail(req, res, 404, "order_not_found", "Pedido nao encontrado.");
  if (!Number.isInteger(version) || version !== order.version) return fail(req, res, 409, "version_conflict", "O pedido foi alterado em outra sessao.");
  if (!(transitions[order.status] || []).includes(nextStatus)) return fail(req, res, 422, "invalid_transition", `Transicao de ${order.status} para ${nextStatus} nao permitida.`);
  if (
    nextStatus === "CONFIRMADO" &&
    order.status === "RECEBIDO" &&
    order.pagamentoMetodoSnapshot === "PIX" &&
    order.pagamentoStatus !== "PAGO"
  ) {
    const onlinePixPending = await prisma.cobrancasFinanceiras.count({
      where: {
        contaId,
        restaurantePedidoId: order.id,
        gateway: "mercadopago",
        pixCopiaCola: { not: null },
      },
    });
    if (onlinePixPending)
      return fail(
        req,
        res,
        422,
        "pix_payment_required",
        "Este pedido só pode ser confirmado após a confirmação do pagamento Pix.",
      );
  }
  if (nextStatus === "CONCLUIDO" && order.origem === "DELIVERY" && order.entregaStatus !== "ENTREGUE") {
    return fail(req, res, 422, "delivery_not_delivered", "Não é possível concluir o pedido enquanto o entregador não confirmar a entrega.");
  }
  if (["EM_PREPARO", "PRONTO"].includes(nextStatus)) {
    const tickets = await prisma.restauranteTicketProducao.count({ where: { contaId, pedidoId: order.id } });
    if (tickets) return fail(req, res, 422, "order_controlled_by_kds", "Atualize este pedido pelos tickets do KDS.");
  }
  const cancellation = nextStatus === "CANCELADO" ? resolveRestaurantCancellation(order.pagamentoStatus) : null;
  let cancelledChargeId: number | null = null;
  if (nextStatus === "CANCELADO" && order.pagamentoStatus === "PENDENTE") {
    try {
      cancelledChargeId = await cancelRestaurantPendingPixPayment({ contaId, orderId: order.id });
    } catch (error) {
      if (error instanceof RestaurantPaymentCancellationError) {
        return fail(req, res, error.code === "payment_already_paid" ? 409 : 502, error.code, error.message);
      }
      throw error;
    }
  }
  const data: any = cancellation && !cancellation.cancelOrder
    ? { pagamentoStatus: cancellation.nextPaymentStatus, version: { increment: 1 } }
    : { status: nextStatus, version: { increment: 1 } };
  const shouldCancelDelivery = Boolean(
    nextStatus === "CANCELADO" &&
      cancellation?.cancelOrder &&
      order.origem === "DELIVERY" &&
      cancellableDeliveryStatuses.has(order.entregaStatus),
  );
  if (cancelledChargeId) data.pagamentoStatus = "FALHOU";
  if (nextStatus === "CONFIRMADO") data.confirmadoAt = new Date();
  if (nextStatus === "EM_PREPARO") { data.producaoStatus = "PREPARANDO"; data.emPreparoAt = new Date(); }
  if (nextStatus === "PRONTO") { data.producaoStatus = "PRONTO"; data.prontoAt = new Date(); }
  if (nextStatus === "CONCLUIDO") data.concluidoAt = new Date();
  if (nextStatus === "CANCELADO" && cancellation?.cancelOrder) data.canceladoAt = new Date();
  if (shouldCancelDelivery) data.entregaStatus = "CANCELADA";
  let updated: any;
  let fidelityProgress: any = null;
  try {
    updated = await prisma.$transaction(async (tx) => {
      const result = await tx.restaurantePedido.updateMany({ where: { id: order.id, contaId, version }, data });
      if (!result.count) return null;
      if (nextStatus === "CONFIRMADO") {
        await debitRestaurantOrderStock(tx, contaId, order.id);
        await dispatchOrderToProduction(tx, contaId, order.id);
      }
      if (nextStatus === "CANCELADO" && cancellation?.cancelOrder) {
        await tx.restauranteTicketProducao.updateMany({
          where: { contaId, pedidoId: order.id },
          data: { version: { increment: 1 } },
        });
        await tx.restauranteTrabalhoImpressao.updateMany({
          where: {
            contaId,
            status: "PENDENTE",
            OR: [{ pedidoId: order.id }, { Ticket: { is: { pedidoId: order.id } } }],
          },
          data: { status: "CANCELADO" },
        });
        // A recompensa é reservada no momento da criação para impedir que o
        // mesmo saldo seja usado em dois pedidos abertos. Só a devolvemos
        // quando o cancelamento realmente encerra o pedido.
        await restoreReservedFidelityRewards(tx, contaId, order.clienteTelefone, order.fidelidadeRecompensasJson);
      }
      if (shouldCancelDelivery) {
        await tx.restauranteEntrega.updateMany({
          where: { pedidoId: order.id, contaId },
          data: { canceladaAt: new Date() },
        });
      }
      if (nextStatus === "CANCELADO" && cancellation?.returnStock) await returnRestaurantOrderStock(tx, contaId, order.id);
      if (cancelledChargeId) {
        await tx.cobrancasFinanceiras.updateMany({
          where: { id: cancelledChargeId, contaId, restaurantePedidoId: order.id, status: "PENDENTE" },
          data: { status: "CANCELADO" },
        });
      }
      if (nextStatus === "CONCLUIDO") fidelityProgress = await applyCompletedOrderFidelity(tx, contaId, order.id);
      return tx.restaurantePedido.findUnique({
        where: { id: order.id },
        include: { itens: true, Mesa: true, tickets: { select: { id: true, pontoId: true } } },
      });
    });
  } catch (error) {
    if (error instanceof CommerceError || error instanceof RestauranteEstoqueError) {
      return fail(req, res, 422, error.code, error.message);
    }
    throw error;
  }
  if (!updated) return fail(req, res, 409, "version_conflict", "O pedido foi alterado em outra sessao.");
  notifyRestaurant(contaId, "pedido", { pedidoId: order.id });
  notifyRestaurant(contaId, "kds", { pedidoId: order.id });
  notifyRestaurant(contaId, "impressao", { pedidoId: order.id });
  notifyRestaurantOrderWhatsApp(order.id, restaurantWhatsAppEventsForOrder(updated));
  if (fidelityProgress) notifyRestaurantOrderWhatsApp(order.id, ["FIDELIDADE"]);
  return ok(req, res, (await withRestaurantCashOrderNumber(prisma, [updated]))[0], cancellation?.httpStatus || 200);
}

export async function getOnlineOrderingStatus(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const [config, caixa] = await Promise.all([
    prisma.restauranteConfig.findUnique({
    where: { contaId },
    select: { aceitarPedidosOnline: true },
    }),
    findOpenRestaurantCash(contaId),
  ]);
  return ok(req, res, { aceitarPedidosOnline: Boolean(config?.aceitarPedidosOnline && caixa) });
}

const onlineOrderingStatusSchema = z.object({ aceitarPedidosOnline: z.boolean() });

export async function saveOnlineOrderingStatus(req: Request, res: Response) {
  const parsed = onlineOrderingStatusSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  if (parsed.data.aceitarPedidosOnline && !(await findOpenRestaurantCash(contaId))) {
    return fail(req, res, 422, "restaurant_cash_closed", "Abra o caixa do Restaurante antes de abrir os pedidos online.");
  }
  const config = await prisma.restauranteConfig.upsert({
    where: { contaId },
    // Este controle é independente das configurações gerais; assim, pausar ou
    // abrir os pedidos não invalida o formulário que o gestor está editando.
    update: { aceitarPedidosOnline: parsed.data.aceitarPedidosOnline },
    create: {
      ...(await prisma.contas.findUniqueOrThrow({
        where: { id: contaId },
        select: { id: true, nome: true, nomeFantasia: true },
      }).then(buildInitialRestaurantConfig)),
      contaId,
      localizacaoJson: Prisma.DbNull,
      aceitarPedidosOnline: parsed.data.aceitarPedidosOnline,
    },
    select: { aceitarPedidosOnline: true },
  });
  return ok(req, res, config);
}

export async function uploadCatalogItemImage(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(req, res, 422, "catalog_item_not_found", "Item de cardapio invalido.");
  if (!req.file?.mimetype?.startsWith("image/")) return fail(req, res, 422, "invalid_image", "Envie um arquivo de imagem valido.");
  const item = await prisma.restauranteCatalogoItem.findFirst({ where: { id, contaId }, select: { id: true, imagem: true, produtoId: true } });
  if (!item) return fail(req, res, 404, "catalog_item_not_found", "Item de cardapio nao encontrado.");
  const processed = await downscaleImage(req.file.buffer, req.file.mimetype, { maxDimension: 1280, quality: 72 });
  if (item.imagem) await deleteStoredFile(item.imagem).catch(() => undefined);
  const key = buildScopedUploadKey(contaId, `restaurante/cardapio/item_${item.id}`, `item-${item.id}-${randomUUID()}.${processed.extension}`);
  const file = await uploadPublicFile({ key, body: processed.buffer, contentType: processed.contentType, cacheControl: "public, max-age=31536000, immutable" });
  const saved = await prisma.restauranteCatalogoItem.update({ where: { id: item.id }, data: { imagem: file.reference, version: { increment: 1 } } });
  if (req.query.atualizarProduto === "true" && item.produtoId) {
    await prisma.produto.updateMany({ where: { id: item.produtoId, contaId }, data: { imagem: file.reference } });
  }
  return ok(req, res, saved);
}

export async function deleteCatalogItemImage(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const id = Number(req.params.id);
  const item = await prisma.restauranteCatalogoItem.findFirst({ where: { id, contaId }, select: { id: true, imagem: true } });
  if (!item) return fail(req, res, 404, "catalog_item_not_found", "Item de cardapio nao encontrado.");
  if (item.imagem) await deleteStoredFile(item.imagem).catch(() => undefined);
  const saved = await prisma.restauranteCatalogoItem.update({ where: { id: item.id }, data: { imagem: null, version: { increment: 1 } } });
  return ok(req, res, saved);
}

export async function publicMenu(req: Request<{ slug: string }>, res: Response) {
  const config = await publicConfig(req.params.slug);
  if (!config) return fail(req, res, 404, "restaurant_not_found", "Cardapio indisponivel.");
  const itemCandidates = await prisma.restauranteCatalogoItem.findMany({
    where: { contaId: config.contaId, disponivel: true }, orderBy: [{ ordem: "asc" }, { id: "asc" }],
    include: {
      Categoria: { select: { id: true, nome: true } },
      Produto: {
        select: {
          nome: true,
          preco: true,
          imagem: true,
          estoque: true,
          controlaEstoque: true,
          status: true,
          ProdutoBase: { select: { Categoria: { select: { id: true, nome: true } } } },
        },
      },
      grupos: {
        where: { Grupo: { ativo: true } },
        orderBy: { ordem: "asc" },
        include: { Grupo: { include: { opcoes: { where: { ativo: true }, orderBy: { ordem: "asc" } } } } },
      },
    },
  });
  const items = itemCandidates.filter((item) => !item.Produto || (
    item.Produto.status === "ATIVO"
    && (!item.Produto.controlaEstoque || Number(item.Produto.estoque) > 0)
  ));
  const caixaAberto = await findOpenRestaurantCash(config.contaId);
  const atendimento = caixaAberto
    ? restaurantOnlineOrderingOpen(config)
    : { aberto: false, mensagem: "Restaurante fechado no momento.", configurado: true };
  const restaurantCustomer = (req as any).restaurantCustomer as { id: number; contaId: number } | null | undefined;
  const customer = restaurantCustomer?.contaId === config.contaId
    ? await prisma.restauranteCliente.findFirst({ where: { id: restaurantCustomer.id, contaId: config.contaId }, select: { telefone: true } })
    : null;
  const fidelity = await currentFidelityForPhone(prisma, config.contaId, customer?.telefone);
  const publicFidelitiesData = publicFidelities(fidelity.programs);
  const fidelityCategoryIds = [...new Set(publicFidelitiesData.flatMap((program: any) => program.categoriaIds))];
  const fidelityCategories = fidelityCategoryIds.length
    ? await prisma.produtoCategoria.findMany({ where: { contaId: config.contaId, id: { in: fidelityCategoryIds } }, select: { id: true, nome: true } })
    : [];
  const fidelityCategoryNames = new Map(fidelityCategories.map((category) => [category.id, category.nome]));
  return ok(req, res, {
    restaurante: {
      nome: config.nomePublico,
      logo: config.Conta.profile,
      slug: config.slug,
      pedidoMinimo: config.pedidoMinimo,
      retiradaAtiva: config.retiradaAtiva,
      deliveryAtivo: config.deliveryAtivo,
      pagamentoOnlineAtivo: config.pagamentoOnlineAtivo,
      pagamentoNaEntregaAtivo: config.pagamentoNaEntregaAtivo,
      atendimento,
      modoFrete: config.modoFrete,
      // Zonas possuem faixas próprias e só podem ser definidas após o endereço.
      // Portanto, o aviso público só anuncia a regra global quando ela é aplicável.
      freteGratisAcima: config.modoFrete === "FIXO" ? config.freteGratisAcima : null,
      temaPersonalizado: config.Conta.ParametrosConta[0]?.temaPersonalizado ?? null,
      fidelidades: publicFidelitiesData.map((program: any) => ({
        ...program,
        categorias: program.categoriaIds.map((id: number) => ({ id, nome: fidelityCategoryNames.get(id) || "Categoria selecionada" })),
      })),
    },
    itens: items,
  });
}

export async function previewPublicCheckout(req: Request<{ slug: string }>, res: Response) {
  const parsed = checkoutPreviewSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const config = await publicConfig(req.params.slug);
  if (!config) return fail(req, res, 404, "restaurant_not_found", "Cardapio indisponivel.");
  try {
    const quote = await calculatePublicCheckout(config, parsed.data, false, true, true);
    const restaurantCustomer = (req as any).restaurantCustomer as { id: number; contaId: number } | null | undefined;
    const customer = restaurantCustomer?.contaId === config.contaId
      ? await prisma.restauranteCliente.findFirst({ where: { id: restaurantCustomer.id, contaId: config.contaId }, select: { telefone: true } })
      : null;
    const fidelity = await currentFidelityForPhone(prisma, config.contaId, parsed.data.clienteTelefone || customer?.telefone);
    const selectedPrograms = fidelity.programs.filter((entry: any) => parsed.data.fidelidadeProgramaIds.includes(entry.program.id));
    const rewards = availableFidelityRewards({ ...fidelity, programs: selectedPrograms }, quote.snapshots);
    const discount = rewards.reduce(
      (total, reward) => total.plus(new Decimal(reward.snapshot.unit).mul(Number(reward.program.descontoPercentual)).div(100)),
      new Decimal(0),
    ).toDecimalPlaces(2);
    if (discount.greaterThan(0)) {
      quote.total = new Decimal(quote.total).minus(discount).toFixed(2);
      (quote as any).desconto = discount.toFixed(2);
    }
    const { snapshots: _snapshots, ...data } = quote;
    return ok(req, res, { ...data, fidelidades: publicFidelities(fidelity.programs) });
  } catch (error) {
    if (error instanceof CheckoutError) return fail(req, res, error.status, error.code, error.message);
    throw error;
  }
}

export async function createPublicOrder(req: Request<{ slug: string }>, res: Response) {
  const key = req.header("Idempotency-Key")?.trim();
  if (!key || key.length < 8 || key.length > 200) return fail(req, res, 400, "idempotency_key_required", "Envie um Idempotency-Key valido.");
  const parsed = pedidoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const config = await publicConfig(req.params.slug);
  if (!config) return fail(req, res, 404, "restaurant_not_found", "Cardapio indisponivel.");
  const caixa = await findOpenRestaurantCash(config.contaId);
  if (!caixa) return fail(req, res, 422, "restaurant_cash_closed", "O Restaurante está com o caixa fechado no momento.");
  const restaurantCustomer = (req as any).restaurantCustomer as { id: number; contaId: number } | null | undefined;
  // Um token de outro restaurante nunca é associado ao pedido deste tenant.
  let restauranteClienteId = restaurantCustomer?.contaId === config.contaId ? restaurantCustomer.id : null;
  // Sem sessão, o telefone informado identifica a conta já cadastrada neste
  // restaurante. Isso mantém o histórico e a fidelidade reunidos quando o
  // cliente fizer login posteriormente, sem afetar o vínculo autenticado.
  if (!restauranteClienteId) {
    const customerByPhone = await prisma.restauranteCliente.findUnique({
      where: {
        contaId_telefoneNormalizado: {
          contaId: config.contaId,
          telefoneNormalizado: normalizeRestaurantPhone(parsed.data.cliente.telefone),
        },
      },
      select: { id: true },
    });
    restauranteClienteId = customerByPhone?.id || null;
  }
  if (isPaymentOnDelivery(parsed.data.pagamento) && !config.pagamentoNaEntregaAtivo) {
    return fail(req, res, 422, "payment_method_unavailable", "O pagamento na retirada ou entrega esta indisponivel.");
  }
  if (!isPaymentOnDelivery(parsed.data.pagamento) && !config.pagamentoOnlineAtivo) {
    return fail(req, res, 422, "payment_method_unavailable", "O pagamento online esta indisponivel.");
  }

  let quote: Awaited<ReturnType<typeof calculatePublicCheckout>>;
  try {
    quote = await calculatePublicCheckout(config, parsed.data, true, true, true);
  } catch (error) {
    if (error instanceof CheckoutError) return fail(req, res, error.status, error.code, error.message);
    throw error;
  }
  // A recompensa e aplicada automaticamente na primeira unidade do produto-premio
  // presente no carrinho. O decremento abaixo acontece na mesma transacao do pedido.
  const fidelity = await currentFidelityForPhone(prisma, config.contaId, parsed.data.cliente.telefone);
  const normalizedPhone = fidelity.normalizedPhone;
  const selectedPrograms = fidelity.programs.filter((entry: any) => parsed.data.fidelidadeProgramaIds.includes(entry.program.id));
  const fidelityRewards = availableFidelityRewards({ ...fidelity, programs: selectedPrograms }, quote.snapshots);
  const fidelityDiscount = fidelityRewards.reduce(
    (total, reward) => total.plus(new Decimal(reward.snapshot.unit).mul(Number(reward.program.descontoPercentual)).div(100)),
    new Decimal(0),
  ).toDecimalPlaces(2);
  if (fidelityDiscount.greaterThan(0)) {
    quote.total = new Decimal(quote.total).minus(fidelityDiscount).toFixed(2);
    (quote as any).desconto = fidelityDiscount.toFixed(2);
  }
  const trocoPara = parsed.data.trocoPara == null ? null : new Decimal(parsed.data.trocoPara).toDecimalPlaces(2);
  if (trocoPara && trocoPara.lessThan(new Decimal(quote.total))) {
    return fail(req, res, 422, "invalid_change_amount", "O valor informado para troco deve ser igual ou maior que o total do pedido.");
  }

  const keyHash = hash(key);
  const bodyHash = hash(JSON.stringify(parsed.data));
  const discardFailedPixCheckout = async (payload: any) => {
    if (parsed.data.pagamento !== "PIX" || !payload?.pedido?.id) return;

    // Se houve persistência parcial da cobrança, o gateway precisa confirmar o
    // cancelamento antes de apagarmos o pedido local.
    await cancelRestaurantPendingPixPayment({
      contaId: config.contaId,
      orderId: payload.pedido.id,
    });

    await prisma.$transaction(async (tx) => {
      await tx.cobrancasFinanceiras.deleteMany({
        where: { contaId: config.contaId, restaurantePedidoId: payload.pedido.id },
      });
      const removed = await tx.restaurantePedido.deleteMany({
        where: {
          id: payload.pedido.id,
          contaId: config.contaId,
          status: "RECEBIDO",
          pagamentoStatus: "PENDENTE",
        },
      });
      await tx.restauranteIdempotencia.deleteMany({
        where: { contaId: config.contaId, chaveHash: keyHash, pedidoId: payload.pedido.id },
      });
      if (removed.count && fidelityRewards.length && normalizedPhone) {
        await Promise.all(fidelityRewards.map((reward) => tx.restauranteFidelidadeProgresso.updateMany({
          where: { contaId: config.contaId, programaId: reward.program.id, telefoneNormalizado: normalizedPhone },
          data: { recompensasDisponiveis: { increment: 1 } },
        })));
      }
    });
  };
  const finalizePayment = async (payload: any) => {
    if (isPaymentOnDelivery(parsed.data.pagamento) || payload.paymentAction) return payload;
    if (parsed.data.pagamento !== "PIX") throw new CheckoutError("unsupported_payment_method", "Pagamento online indisponível para este método.", 422);
    try {
      const paymentAction = await createRestaurantOnlinePayment({
        order: payload.pedido,
        method: "PIX",
        slug: config.slug,
        trackingToken: payload.trackingToken,
        idempotencyKey: key,
      });
      const completed = { ...payload, paymentAction };
      await prisma.restauranteIdempotencia.update({
        where: { contaId_chaveHash: { contaId: config.contaId, chaveHash: keyHash } },
        data: { respostaJson: completed as any },
      });
      return completed;
    } catch (error) {
      await discardFailedPixCheckout(payload);
      throw error;
    }
  };

  const previous = await prisma.restauranteIdempotencia.findUnique({ where: { contaId_chaveHash: { contaId: config.contaId, chaveHash: keyHash } } });
  if (previous) {
    if (previous.requestHash !== bodyHash) return fail(req, res, 409, "idempotency_conflict", "Esta chave ja foi usada com outro conteudo.");
    if (previous.respostaJson) {
      try {
        return ok(req, res, await finalizePayment(previous.respostaJson));
      } catch {
        return fail(req, res, 502, "payment_gateway_unavailable", "Não foi possível gerar o Pix. Nenhum pedido foi criado.");
      }
    }
  }

  const trackingToken = randomBytes(32).toString("base64url");
  let response: any;
  let createdOrder = false;
  try {
    response = await prisma.$transaction(async (tx) => {
      const codigo = createInternalOrderCode();
      const order = await tx.restaurantePedido.create({
        data: {
          contaId: config.contaId,
          restauranteCaixaId: caixa.id,
          codigo,
          origem: parsed.data.origem,
          pagamentoStatus: isPaymentOnDelivery(parsed.data.pagamento) ? "NA_ENTREGA" : "PENDENTE",
          pagamentoMetodoSnapshot: parsed.data.pagamento,
          trocoParaSnapshot: trocoPara,
          entregaStatus: parsed.data.origem === "DELIVERY" ? "AGUARDANDO_DESPACHO" : "NAO_APLICAVEL",
          restauranteClienteId,
          clienteNomeSnapshot: parsed.data.cliente.nome,
          clienteTelefone: parsed.data.cliente.telefone,
          clienteEmail: parsed.data.cliente.email,
          enderecoSnapshotJson: parsed.data.endereco as any,
          zonaEntregaSnapshotJson: quote.zone as any,
          subtotal: quote.subtotal,
          frete: quote.frete,
          desconto: (quote as any).desconto || 0,
          total: quote.total,
          observacao: parsed.data.observacao,
          trackingTokenHash: hash(trackingToken),
          fidelidadeRecompensasJson: fidelityRewards.map((reward) => reward.program.id) as any,
          itens: {
            create: quote.snapshots.map(({ requested, item, selections, unit, line }) => ({
              catalogoItemId: item.id,
              produtoId: item.produtoId,
              quantidade: requested.quantidade,
              nomeSnapshot: item.nomePublico || item.Produto?.nome || "Item do cardapio",
              precoUnitarioSnapshot: unit,
              subtotalSnapshot: line,
              tamanhoSnapshot: requested.tamanho,
              selecoesSnapshotJson: selections as any,
              regraPrecoSnapshot: item.regraPrecoSabores,
              observacao: requested.observacao,
            })),
          },
        },
        include: { itens: true },
      });
      if (fidelityRewards.length && normalizedPhone) {
        for (const reward of fidelityRewards) {
          const claimed = await tx.restauranteFidelidadeProgresso.updateMany({
            where: { contaId: config.contaId, programaId: reward.program.id, telefoneNormalizado: normalizedPhone, recompensasDisponiveis: { gt: 0 } },
            data: { recompensasDisponiveis: { decrement: 1 } },
          });
          if (!claimed.count) throw new CheckoutError("fidelity_reward_unavailable", "A recompensa foi usada em outro pedido. Atualize o carrinho.", 409);
        }
      }
      const payload = { pedido: order, trackingToken, paymentAction: null };
      await tx.restauranteIdempotencia.create({
        data: {
          contaId: config.contaId,
          chaveHash: keyHash,
          requestHash: bodyHash,
          pedidoId: order.id,
          respostaJson: payload as any,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      });
      return payload;
    });
    createdOrder = true;
  } catch (error: any) {
    if (error?.code !== "P2002") throw error;
    const winner = await prisma.restauranteIdempotencia.findUnique({ where: { contaId_chaveHash: { contaId: config.contaId, chaveHash: keyHash } } });
    if (!winner || winner.requestHash !== bodyHash || !winner.respostaJson) throw error;
    response = winner.respostaJson;
  }
  try {
    response = await finalizePayment(response);
  } catch {
    return fail(req, res, 502, "payment_gateway_unavailable", "Não foi possível gerar o Pix. Nenhum pedido foi criado.");
  }
  if (createdOrder) {
    notifyRestaurant(config.contaId, "pedido", { pedidoId: response.pedido.id, reason: "created" });
    try {
      const firstItem = response.pedido.itens[0];
      const firstName = parsed.data.cliente.nome.trim().split(/\s+/)[0] || "Alguém";
      if (firstItem?.nomeSnapshot) sendRestaurantPublicSale(config.slug, { cliente: firstName, produto: firstItem.nomeSnapshot });
    } catch { /* O pedido não depende de Socket.IO. */ }
  }
  notifyRestaurantOrderWhatsApp(response.pedido.id, ["PEDIDO_FEITO"]);
  const pedidoVisual = (await withRestaurantCashOrderNumber(prisma, [response.pedido]))[0];
  return ok(req, res, { ...response, pedido: pedidoVisual }, 201);
}

export async function publicTracking(req: Request, res: Response) {
  const token = String(req.params.token || "");
  const order = await prisma.restaurantePedido.findUnique({
    where: { trackingTokenHash: hash(token) },
    select: {
      id: true,
      contaId: true,
      codigo: true,
      restauranteCaixaId: true,
      origem: true,
      status: true,
      producaoStatus: true,
      pagamentoStatus: true,
      pagamentoMetodoSnapshot: true,
      trocoParaSnapshot: true,
      entregaStatus: true,
      subtotal: true,
      frete: true,
      total: true,
      createdAt: true,
      updatedAt: true,
      confirmadoAt: true,
      emPreparoAt: true,
      prontoAt: true,
      concluidoAt: true,
      canceladoAt: true,
      tickets: { select: { status: true, createdAt: true, iniciadoAt: true, prontoAt: true, entregueAt: true } },
      Entrega: {
        select: {
          ofertadaAt: true,
          atribuidaAt: true,
          retiradaAt: true,
          emRotaAt: true,
          entregueAt: true,
          Entregador: { select: { ultimaLatitude: true, ultimaLongitude: true, ultimaLocalizacaoAt: true } },
        },
      },
      Cobrancas: { orderBy: { dataCadastro: "desc" }, take: 1, select: { status: true, externalLink: true, pixCopiaCola: true, dataVencimento: true } },
      itens: {
        orderBy: { id: "asc" },
        select: {
          nomeSnapshot: true,
          quantidade: true,
          subtotalSnapshot: true,
          selecoesSnapshotJson: true,
        },
      },
    },
  });
  if (!order) return fail(req, res, 404, "order_not_found", "Pedido nao encontrado.");
  const first = (values: Array<Date | null | undefined>) => values.filter(Boolean).sort((a, b) => Number(a) - Number(b))[0] || null;
  const last = (values: Array<Date | null | undefined>) => values.filter(Boolean).sort((a, b) => Number(b) - Number(a))[0] || null;
  const timeline: Array<{ key: string; titulo: string; descricao: string; ocorreuEm: Date }> = [];
  const add = (key: string, titulo: string, descricao: string, ocorreuEm: Date | null) => { if (ocorreuEm) timeline.push({ key, titulo, descricao, ocorreuEm }); };
  add("recebido", "Pedido recebido", "Seu pedido entrou na fila do restaurante.", order.createdAt);
  add("confirmado", "Pedido confirmado", "O restaurante confirmou e enviou o pedido para produção.", order.confirmadoAt || first(order.tickets.map((ticket) => ticket.createdAt)));
  add("preparo", "Em preparo", "A equipe começou a preparar seu pedido.", order.emPreparoAt || first(order.tickets.map((ticket) => ticket.iniciadoAt)));
  add("pronto", "Pedido pronto", "Seu pedido está pronto para retirada ou despacho.", order.prontoAt || last(order.tickets.map((ticket) => ticket.prontoAt)));
  if (order.origem === "DELIVERY") {
    add("ofertada", "Buscando entregador", "A entrega foi disponibilizada para a equipe.", order.Entrega?.ofertadaAt || null);
    add("atribuida", "Entregador atribuído", "Um entregador assumiu seu pedido.", order.Entrega?.atribuidaAt || null);
    add("retirada", "Pedido retirado", "O entregador retirou o pedido no restaurante.", order.Entrega?.retiradaAt || null);
    add("rota", "Saiu para entrega", "O entregador está a caminho do seu endereço.", order.Entrega?.emRotaAt || null);
    add("entregue", "Entrega concluída", "Seu pedido foi entregue.", order.Entrega?.entregueAt || null);
  }
  add("concluido", "Pedido concluído", "Obrigado por pedir com a gente.", order.concluidoAt);
  add("cancelado", "Pedido cancelado", "Este pedido foi cancelado.", order.canceladoAt);
  timeline.sort((a, b) => a.ocorreuEm.getTime() - b.ocorreuEm.getTime());

  const completed = await prisma.restaurantePedido.findMany({
    where: { contaId: order.contaId, origem: order.origem, status: "CONCLUIDO", concluidoAt: { not: null } },
    select: { createdAt: true, concluidoAt: true },
    orderBy: { concluidoAt: "desc" },
    take: 30,
  });
  const durations = completed
    .filter((item) => item.concluidoAt)
    .map((item) => Math.max(1, Math.round((item.concluidoAt!.getTime() - item.createdAt.getTime()) / 60_000)));
  const tempoMedioEsperaMinutos = durations.length
    ? Math.round(durations.reduce((sum, minutes) => sum + minutes, 0) / durations.length)
    : order.origem === "DELIVERY" ? 45 : 25;
  const location = await prisma.restauranteConfig.findUnique({ where: { contaId: order.contaId }, select: { localizacaoJson: true, slug: true } });
  const driver = order.entregaStatus === "EM_ROTA" ? order.Entrega?.Entregador : null;
  const acompanhamentoEntrega = driver?.ultimaLatitude != null && driver?.ultimaLongitude != null
    ? { origem: location?.localizacaoJson || null, entregador: { latitude: driver.ultimaLatitude, longitude: driver.ultimaLongitude, updatedAt: driver.ultimaLocalizacaoAt } }
    : null;
  const charge = order.Cobrancas[0];
  const paymentAction = charge && order.pagamentoStatus === "PENDENTE" && (charge.externalLink || charge.pixCopiaCola)
    ? await restaurantPaymentAction(charge)
    : null;
  const podeCancelar = canCustomerCancelRestaurantOrder(order);
  const pedidoVisual = (await withRestaurantCashOrderNumber(prisma, [order]))[0];
  const { contaId: _contaId, tickets: _tickets, Entrega: _entrega, Cobrancas: _charges, ...publicOrder } = pedidoVisual;
  return ok(req, res, { ...publicOrder, cardapioSlug: location?.slug || null, paymentAction, timeline, tempoMedioEsperaMinutos, tempoMedioBase: durations.length ? "historico" : "estimativa", acompanhamentoEntrega, podeCancelar });
}

export async function cancelPublicOrder(req: Request, res: Response) {
  const token = String(req.params.token || "");
  const order = await prisma.restaurantePedido.findUnique({
    where: { trackingTokenHash: hash(token) },
    select: {
      id: true, contaId: true, status: true, version: true, pagamentoStatus: true, emPreparoAt: true,
      tickets: { select: { status: true, iniciadoAt: true } },
    },
  });
  if (!order) return fail(req, res, 404, "order_not_found", "Pedido nao encontrado.");
  if (order.status === "CANCELADO") return publicTracking(req, res);
  if (!canCustomerCancelRestaurantOrder(order)) {
    return fail(req, res, 422, "customer_cancellation_unavailable", "O pedido não pode mais ser cancelado porque o preparo já foi iniciado.");
  }

  const cancellation = resolveRestaurantCancellation(order.pagamentoStatus);
  let cancelledChargeId: number | null = null;
  if (order.pagamentoStatus === "PENDENTE") {
    try {
      cancelledChargeId = await cancelRestaurantPendingPixPayment({ contaId: order.contaId, orderId: order.id });
    } catch (error) {
      if (error instanceof RestaurantPaymentCancellationError) {
        return fail(req, res, error.code === "payment_already_paid" ? 409 : 502, error.code, error.message);
      }
      throw error;
    }
  }
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    // Invalida leituras pendentes do KDS antes de cancelar: se alguém iniciar o ticket,
    // a versão muda e a cozinha precisa atualizar a tela.
    await tx.restauranteTicketProducao.updateMany({
      where: { contaId: order.contaId, pedidoId: order.id, status: "PENDENTE", iniciadoAt: null },
      data: { version: { increment: 1 } },
    });
    const startedTickets = await tx.restauranteTicketProducao.count({
      where: { contaId: order.contaId, pedidoId: order.id, OR: [{ iniciadoAt: { not: null } }, { status: { not: "PENDENTE" } }] },
    });
    if (startedTickets) return null;

    const result = await tx.restaurantePedido.updateMany({
      where: { id: order.id, contaId: order.contaId, version: order.version, status: { in: ["RECEBIDO", "CONFIRMADO"] }, emPreparoAt: null },
      data: { status: "CANCELADO", pagamentoStatus: cancelledChargeId ? "FALHOU" : cancellation.nextPaymentStatus, canceladoAt: now, version: { increment: 1 } },
    });
    if (!result.count) return null;
    await tx.restauranteTrabalhoImpressao.updateMany({
      where: { contaId: order.contaId, status: "PENDENTE", Ticket: { pedidoId: order.id } },
      data: { status: "CANCELADO" },
    });
    if (cancellation.returnStock) await returnRestaurantOrderStock(tx, order.contaId, order.id);
    if (cancelledChargeId) {
      await tx.cobrancasFinanceiras.updateMany({
        where: { id: cancelledChargeId, contaId: order.contaId, restaurantePedidoId: order.id, status: "PENDENTE" },
        data: { status: "CANCELADO" },
      });
    }
    return true;
  });
  if (!updated) return fail(req, res, 409, "customer_cancellation_conflict", "O pedido avançou para preparo. Atualize o acompanhamento.");

  notifyRestaurant(order.contaId, "pedido", { pedidoId: order.id });
  notifyRestaurant(order.contaId, "kds", { pedidoId: order.id });
  notifyRestaurant(order.contaId, "impressao", { pedidoId: order.id });
  sendRestaurantPublicOrderUpdate(order.id, { pedidoId: order.id });
  return publicTracking(req, res);
}

export async function listTables(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const tables = await prisma.restauranteMesa.findMany({
    where: { contaId },
    orderBy: [{ ativa: "desc" }, { nome: "asc" }],
    include: {
      sessoes: {
        where: { status: { in: ["ABERTA", "AGUARDANDO_CONTA"] } },
        orderBy: { abertaAt: "desc" },
        take: 1,
        include: {
          comandas: { include: { ComandaOperacao: { include: { itens: true, pagamentos: true } } } },
          pedidos: { where: { status: { not: "CANCELADO" } }, orderBy: { createdAt: "desc" }, include: { itens: true } },
        },
      },
    },
  });
  return ok(req, res, tables);
}

export async function saveTable(req: Request, res: Response) {
  const parsed = mesaSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  const id = Number(req.params.id || 0);
  const current = id ? await prisma.restauranteMesa.findFirst({ where: { id, contaId } }) : null;
  if (id && !current) return fail(req, res, 404, "table_not_found", "Mesa nao encontrada.");
  if (current && parsed.data.version && parsed.data.version !== current.version) {
    return fail(req, res, 409, "version_conflict", "A mesa foi alterada em outra sessao.");
  }
  const { version: _version, ...data } = parsed.data;
  try {
    const saved = current
      ? await prisma.restauranteMesa.update({ where: { id: current.id }, data: { ...data, version: { increment: 1 } } })
      : await prisma.restauranteMesa.create({ data: { ...data, contaId } });
    notifyRestaurant(contaId, "mesas", { mesaId: saved.id });
    return ok(req, res, saved, current ? 200 : 201);
  } catch (error: any) {
    if (error?.code === "P2002") return fail(req, res, 409, "table_name_conflict", "Ja existe uma mesa com este nome.");
    throw error;
  }
}

export async function openTableSession(req: Request, res: Response) {
  const parsed = abrirMesaSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId, userId } = getCustomRequest(req).customData;
  const mesaId = Number(req.params.id);
  const table = await prisma.restauranteMesa.findFirst({ where: { id: mesaId, contaId, ativa: true } });
  if (!table) return fail(req, res, 404, "table_not_found", "Mesa ativa nao encontrada.");
  try {
    const session = await prisma.$transaction(async (tx) => {
      await claimRestaurantTable(tx, contaId, mesaId);
      const uid = `R${randomBytes(3).toString("hex").slice(0, 5).toUpperCase()}`;
      const command = await tx.comandaOperacao.create({
      data: {
        Uid: uid,
        contaId,
        clienteNomeSnapshot: parsed.data.clienteNome || table.nome,
        observacao: parsed.data.observacao,
        historicos: { create: { evento: "CRIADA_RESTAURANTE", usuarioId: userId, payloadJson: JSON.stringify({ mesaId }) } },
      },
    });
      return tx.restauranteSessaoMesa.create({
      data: {
        contaId,
        mesaId,
        pessoas: parsed.data.pessoas,
        observacao: parsed.data.observacao,
        comandas: { create: { comandaOperacaoId: command.id, nome: "Principal" } },
      },
      include: { comandas: { include: { ComandaOperacao: true } } },
    });
    });
    notifyRestaurant(contaId, "mesas", { mesaId, sessaoId: session.id });
    return ok(req, res, session, 201);
  } catch (error) {
    if (error instanceof RestaurantTableUnavailableError) {
      return fail(req, res, 409, "table_not_available", error.message);
    }
    throw error;
  }
}

export async function waitTableBill(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const mesaId = Number(req.params.id);
  const session = await prisma.restauranteSessaoMesa.findFirst({
    where: { contaId, mesaId, status: "ABERTA" },
    include: { comandas: true },
  });
  if (!session) return fail(req, res, 404, "open_table_session_not_found", "Atendimento aberto nao encontrado.");
  await prisma.$transaction([
    prisma.restauranteSessaoMesa.update({ where: { id: session.id }, data: { status: "AGUARDANDO_CONTA" } }),
    prisma.restauranteMesa.update({ where: { id: mesaId }, data: { status: "AGUARDANDO_CONTA", version: { increment: 1 } } }),
    prisma.comandaOperacao.updateMany({
      where: { id: { in: session.comandas.map((item) => item.comandaOperacaoId) }, contaId, status: "ABERTA" },
      data: { status: "PENDENTE", fechamento: new Date() },
    }),
  ]);
  notifyRestaurant(contaId, "mesas", { mesaId, sessaoId: session.id });
  return ok(req, res, { id: session.id, status: "AGUARDANDO_CONTA" });
}

export async function releaseTable(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const mesaId = Number(req.params.id);
  const session = await prisma.restauranteSessaoMesa.findFirst({
    where: { contaId, mesaId, status: { in: ["ABERTA", "AGUARDANDO_CONTA"] } },
    include: { comandas: { include: { ComandaOperacao: true } } },
  });
  if (!session) return fail(req, res, 404, "table_session_not_found", "Atendimento da mesa nao encontrado.");
  const unpaid = session.comandas.some(({ ComandaOperacao: command }) =>
    Number(command.total) > 0 && !["FATURADA", "CANCELADA"].includes(command.status),
  );
  if (unpaid) return fail(req, res, 422, "table_has_open_bill", "Fature ou cancele as comandas antes de liberar a mesa.");
  await prisma.$transaction([
    prisma.restauranteSessaoMesa.update({ where: { id: session.id }, data: { status: "FECHADA", fechadaAt: new Date() } }),
    prisma.restauranteMesa.update({ where: { id: mesaId }, data: { status: "LIMPEZA", version: { increment: 1 } } }),
  ]);
  notifyRestaurant(contaId, "mesas", { mesaId, sessaoId: session.id });
  return ok(req, res, { id: session.id, status: "FECHADA", mesaStatus: "LIMPEZA" });
}

export async function finishTableCleaning(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const mesaId = Number(req.params.id);
  const result = await prisma.restauranteMesa.updateMany({
    where: { id: mesaId, contaId, ativa: true, status: "LIMPEZA" },
    data: { status: "LIVRE", version: { increment: 1 } },
  });
  if (!result.count) return fail(req, res, 422, "table_not_cleaning", "A mesa nao esta aguardando limpeza.");
  notifyRestaurant(contaId, "mesas", { mesaId });
  return ok(req, res, { id: mesaId, status: "LIVRE" });
}

export async function createTableOrder(req: Request, res: Response) {
  const parsed = pedidoInternoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId, userId } = getCustomRequest(req).customData;
  let caixa: { id: number };
  try {
    caixa = await requireOpenRestaurantCash(contaId);
  } catch (error) {
    if (error instanceof RestaurantCashClosedError) {
      return fail(req, res, 422, error.code, error.message);
    }
    throw error;
  }
  const sessionId = Number(req.params.id);
  const session = await prisma.restauranteSessaoMesa.findFirst({
    where: { id: sessionId, contaId, status: "ABERTA" },
    include: { Mesa: true, comandas: { include: { ComandaOperacao: true }, orderBy: { createdAt: "asc" }, take: 1 } },
  });
  if (!session || !session.comandas[0]) return fail(req, res, 404, "open_table_session_not_found", "Atendimento aberto nao encontrado.");
  if (session.comandas[0].ComandaOperacao.status !== "ABERTA") {
    return fail(req, res, 422, "table_bill_already_requested", "A conta desta mesa ja foi solicitada.");
  }
  const config = await prisma.restauranteConfig.findUnique({ where: { contaId } });
  if (!config) return fail(req, res, 422, "restaurant_not_configured", "Configure o restaurante antes de lancar pedidos.");
  let quote: Awaited<ReturnType<typeof calculatePublicCheckout>>;
  try {
    quote = await calculatePublicCheckout(
      { ...config, retiradaAtiva: true, pedidoMinimo: new Decimal(0) },
      { origem: "RETIRADA", fidelidadeProgramaIds: [], itens: parsed.data.itens },
      false,
      false,
    );
  } catch (error) {
    if (error instanceof CheckoutError) return fail(req, res, error.status, error.code, error.message);
    throw error;
  }

  const trackingToken = randomBytes(32).toString("base64url");
  const commandId = session.comandas[0].comandaOperacaoId;
  let order: any;
  try {
    order = await prisma.$transaction(async (tx) => {
      const codigo = createInternalOrderCode();
      const created = await tx.restaurantePedido.create({
        data: {
          contaId,
          restauranteCaixaId: caixa.id,
          codigo,
          origem: "MESA",
          status: "CONFIRMADO",
          pagamentoStatus: "NA_ENTREGA",
          pagamentoMetodoSnapshot: "MESA",
          mesaId: session.mesaId,
          sessaoMesaId: session.id,
          comandaOperacaoId: commandId,
          clienteNomeSnapshot: session.Mesa.nome,
          subtotal: quote.subtotal,
          frete: 0,
          total: quote.total,
          observacao: parsed.data.observacao,
          trackingTokenHash: hash(trackingToken),
          itens: {
            create: quote.snapshots.map(({ requested, item, selections, unit, line }) => ({
              catalogoItemId: item.id,
              produtoId: item.produtoId,
              quantidade: requested.quantidade,
              nomeSnapshot: item.nomePublico || item.Produto?.nome || "Item do cardapio",
              precoUnitarioSnapshot: unit,
              subtotalSnapshot: line,
              tamanhoSnapshot: requested.tamanho,
              selecoesSnapshotJson: selections as any,
              regraPrecoSnapshot: item.regraPrecoSabores,
              observacao: requested.observacao,
            })),
          },
        },
        include: { itens: true, Mesa: true },
      });
      await debitRestaurantOrderStock(tx, contaId, created.id);
      await tx.comandaOperacaoItem.createMany({
        data: quote.snapshots.map(({ requested, item, unit, line }) => ({
          comandaId: commandId,
          origemTipo: item.produtoId ? "PRODUTO" : "AVULSO",
          origemId: item.produtoId ? String(item.produtoId) : null,
          nomeSnapshot: item.nomePublico || item.Produto?.nome || "Item do cardapio",
          valorUnitarioSnapshot: unit,
          quantidade: requested.quantidade,
          subtotal: line,
        })),
      });
      await tx.comandaOperacao.update({
        where: { id: commandId },
        data: {
          total: { increment: quote.total },
          historicos: { create: { evento: "PEDIDO_RESTAURANTE", usuarioId: userId, payloadJson: JSON.stringify({ pedidoId: created.id }) } },
        },
      });
      await dispatchOrderToProduction(tx, contaId, created.id, { requireDestination: true });
      return created;
    });
  } catch (error) {
    if (error instanceof ProductionRoutingMissingError) {
      return fail(req, res, 422, "production_route_missing", error.message);
    }
    if (error instanceof CommerceError || error instanceof RestauranteEstoqueError) {
      return fail(req, res, 422, error.code, error.message);
    }
    throw error;
  }
  notifyRestaurant(contaId, "pedido", { pedidoId: order.id, reason: "table-created" });
  notifyRestaurant(contaId, "mesas", { mesaId: session.mesaId });
  notifyRestaurant(contaId, "kds", { pedidoId: order.id });
  notifyRestaurant(contaId, "impressao", { pedidoId: order.id });
  return ok(req, res, (await withRestaurantCashOrderNumber(prisma, [order]))[0], 201);
}

/**
 * Pedido criado pelo backoffice, sem mesa nem comanda. Ele usa a mesma cotação,
 * estoque e expedição do pedido de mesa, portanto somente itens roteados chegam ao KDS.
 */
export async function createManualOrder(req: Request, res: Response) {
  const parsed = pedidoManualSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  let caixa: { id: number };
  try {
    caixa = await requireOpenRestaurantCash(contaId);
  } catch (error) {
    if (error instanceof RestaurantCashClosedError) {
      return fail(req, res, 422, error.code, error.message);
    }
    throw error;
  }
  const config = await prisma.restauranteConfig.findUnique({ where: { contaId } });
  if (!config) return fail(req, res, 422, "restaurant_not_configured", "Configure o restaurante antes de lançar pedidos.");
  const customer = parsed.data.clienteId
    ? await prisma.clientesFornecedores.findFirst({
        where: { id: parsed.data.clienteId, contaId },
        select: { id: true, nome: true, telefone: true, whastapp: true },
      })
    : null;
  if (parsed.data.clienteId && !customer) {
    return fail(req, res, 422, "customer_not_found", "O cliente selecionado não pertence a esta conta.");
  }

  let quote: Awaited<ReturnType<typeof calculatePublicCheckout>>;
  try {
    quote = await calculatePublicCheckout(
      { ...config, retiradaAtiva: true, pedidoMinimo: new Decimal(0) },
      { origem: "RETIRADA", fidelidadeProgramaIds: [], itens: parsed.data.itens },
      false,
      false,
    );
  } catch (error) {
    if (error instanceof CheckoutError) return fail(req, res, error.status, error.code, error.message);
    throw error;
  }

  try {
    const order = await prisma.$transaction(async (tx) => {
      const codigo = createInternalOrderCode();
      const created = await tx.restaurantePedido.create({
        data: {
          contaId,
          restauranteCaixaId: caixa.id,
          codigo,
          origem: "RETIRADA",
          status: "CONFIRMADO",
          pagamentoStatus: "NA_ENTREGA",
          pagamentoMetodoSnapshot: "MANUAL",
          clienteId: customer?.id || null,
          clienteNomeSnapshot: parsed.data.clienteNome || customer?.nome || null,
          clienteTelefone: parsed.data.clienteTelefone || customer?.telefone || customer?.whastapp || null,
          subtotal: quote.subtotal,
          frete: 0,
          total: quote.total,
          observacao: parsed.data.observacao,
          trackingTokenHash: hash(randomBytes(32).toString("base64url")),
          itens: {
            create: quote.snapshots.map(({ requested, item, selections, unit, line }) => ({
              catalogoItemId: item.id,
              produtoId: item.produtoId,
              quantidade: requested.quantidade,
              nomeSnapshot: item.nomePublico || item.Produto?.nome || "Item do cardápio",
              precoUnitarioSnapshot: unit,
              subtotalSnapshot: line,
              tamanhoSnapshot: requested.tamanho,
              selecoesSnapshotJson: selections as any,
              regraPrecoSnapshot: item.regraPrecoSabores,
              observacao: requested.observacao,
            })),
          },
        },
        include: { itens: true, tickets: { select: { id: true } } },
      });
      await debitRestaurantOrderStock(tx, contaId, created.id);
      await dispatchOrderToProduction(tx, contaId, created.id, { requireDestination: true });
      return tx.restaurantePedido.findUniqueOrThrow({
        where: { id: created.id }, include: { itens: true, Mesa: true, tickets: { select: { id: true } } },
      });
    });
    notifyRestaurant(contaId, "pedido", { pedidoId: order.id, reason: "manual-created" });
    notifyRestaurant(contaId, "kds", { pedidoId: order.id });
    notifyRestaurant(contaId, "impressao", { pedidoId: order.id });
    return ok(req, res, (await withRestaurantCashOrderNumber(prisma, [order]))[0], 201);
  } catch (error) {
    if (error instanceof ProductionRoutingMissingError) {
      return fail(req, res, 422, "production_route_missing", error.message);
    }
    if (error instanceof CommerceError || error instanceof RestauranteEstoqueError) {
      return fail(req, res, 422, error.code, error.message);
    }
    throw error;
  }
}

export async function updateOrderCustomer(req: Request, res: Response) {
  const parsed = pedidoClienteEdicaoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  const orderId = Number(req.params.id);
  const order = await prisma.restaurantePedido.findFirst({
    where: { id: orderId, contaId },
    select: { id: true, status: true, version: true },
  });
  if (!order) return fail(req, res, 404, "order_not_found", "Pedido não encontrado.");
  if (["CONCLUIDO", "CANCELADO"].includes(order.status)) {
    return fail(req, res, 422, "order_closed", "Não é possível alterar os dados de um pedido finalizado ou cancelado.");
  }
  if (order.version !== parsed.data.version) {
    return fail(req, res, 409, "version_conflict", "O pedido foi alterado em outra sessão. Atualize a tela antes de salvar.");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.restaurantePedido.updateMany({
      where: { id: order.id, contaId, version: parsed.data.version, status: { notIn: ["CONCLUIDO", "CANCELADO"] } },
      data: {
        clienteNomeSnapshot: parsed.data.clienteNome || null,
        clienteTelefone: parsed.data.clienteTelefone || null,
        clienteEmail: parsed.data.clienteEmail || null,
        version: { increment: 1 },
      },
    });
    if (!result.count) return null;
    return tx.restaurantePedido.findUnique({
      where: { id: order.id },
      include: { itens: true, Mesa: true, tickets: { select: { id: true, pontoId: true } } },
    });
  });
  if (!updated) return fail(req, res, 409, "version_conflict", "O pedido foi alterado em outra sessão. Atualize a tela antes de salvar.");
  notifyRestaurant(contaId, "pedido", { pedidoId: updated.id, reason: "customer-updated" });
  notifyRestaurant(contaId, "kds", { pedidoId: updated.id, reason: "customer-updated" });
  return ok(req, res, (await withRestaurantCashOrderNumber(prisma, [updated]))[0]);
}

export async function updateOrderItems(req: Request, res: Response) {
  const parsed = pedidoItensEdicaoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  const orderId = Number(req.params.id);
  const order = await prisma.restaurantePedido.findFirst({
    where: { id: orderId, contaId },
    include: { tickets: { select: { id: true, status: true } } },
  });
  if (!order) return fail(req, res, 404, "order_not_found", "Pedido não encontrado.");
  if (!["RECEBIDO", "CONFIRMADO"].includes(order.status)) {
    return fail(req, res, 422, "order_in_production", "Os itens só podem ser alterados antes do início do preparo.");
  }
  if (order.origem === "MESA") {
    return fail(req, res, 422, "table_order_edit_unsupported", "Edite pedidos de mesa pela comanda para manter o fechamento correto.");
  }
  if (order.pagamentoStatus === "PAGO") {
    return fail(req, res, 422, "paid_order_edit_unsupported", "Não é possível alterar os itens de um pedido já pago.");
  }
  if (order.tickets.some((ticket) => ticket.status !== "PENDENTE")) {
    return fail(req, res, 422, "kds_started", "A cozinha já iniciou este pedido. Não é mais possível alterar os itens.");
  }
  if (order.version !== parsed.data.version) {
    return fail(req, res, 409, "version_conflict", "O pedido foi alterado em outra sessão. Atualize a tela antes de salvar.");
  }

  const config = await prisma.restauranteConfig.findUnique({ where: { contaId } });
  if (!config) return fail(req, res, 422, "restaurant_not_configured", "Configure o restaurante antes de editar pedidos.");
  const endereco = order.origem === "DELIVERY" ? enderecoSchema.safeParse(order.enderecoSnapshotJson) : null;
  if (order.origem === "DELIVERY" && !endereco?.success) {
    return fail(req, res, 422, "order_address_invalid", "O endereço deste pedido não permite recalcular os itens.");
  }

  let quote: Awaited<ReturnType<typeof calculatePublicCheckout>>;
  try {
    const origemCheckout = order.origem === "DELIVERY" ? "DELIVERY" : "RETIRADA";
    quote = await calculatePublicCheckout(
      config,
      {
        origem: origemCheckout,
        ...(endereco?.success ? { endereco: endereco.data } : {}),
        itens: parsed.data.itens,
        fidelidadeProgramaIds: [],
      },
      false,
      false,
    );
  } catch (error) {
    if (error instanceof CheckoutError) return fail(req, res, error.status, error.code, error.message);
    throw error;
  }

  try {
    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.restaurantePedido.updateMany({
        where: { id: order.id, contaId, version: parsed.data.version, status: { in: ["RECEBIDO", "CONFIRMADO"] } },
        data: {
          subtotal: quote.subtotal,
          frete: quote.frete,
          total: Decimal.max(new Decimal(quote.total).minus(order.desconto), 0),
          zonaEntregaSnapshotJson: quote.zone as any,
          observacao: parsed.data.observacao || null,
          version: { increment: 1 },
        },
      });
      if (!result.count) return null;

      await returnRestaurantOrderStock(tx, contaId, order.id);
      await tx.restauranteTicketProducao.deleteMany({ where: { contaId, pedidoId: order.id } });
      await tx.restaurantePedidoItem.deleteMany({ where: { pedidoId: order.id } });
      await tx.restaurantePedidoItem.createMany({
        data: quote.snapshots.map(({ requested, item, selections, unit, line }) => ({
          pedidoId: order.id,
          catalogoItemId: item.id,
          produtoId: item.produtoId,
          quantidade: requested.quantidade,
          nomeSnapshot: item.nomePublico || item.Produto?.nome || "Item do cardápio",
          precoUnitarioSnapshot: unit,
          subtotalSnapshot: line,
          tamanhoSnapshot: requested.tamanho,
          selecoesSnapshotJson: selections as any,
          regraPrecoSnapshot: item.regraPrecoSabores,
          observacao: requested.observacao,
        })),
      });
      if (order.status === "CONFIRMADO") await debitRestaurantOrderStock(tx, contaId, order.id);
      await dispatchOrderToProduction(tx, contaId, order.id, { requireDestination: true });
      return tx.restaurantePedido.findUnique({
        where: { id: order.id },
        include: { itens: true, Mesa: true, tickets: { select: { id: true, pontoId: true } } },
      });
    });
    if (!updated) return fail(req, res, 409, "version_conflict", "O pedido foi alterado em outra sessão. Atualize a tela antes de salvar.");
    notifyRestaurant(contaId, "pedido", { pedidoId: updated.id, reason: "items-updated" });
    notifyRestaurant(contaId, "kds", { pedidoId: updated.id, reason: "items-updated" });
    notifyRestaurant(contaId, "impressao", { pedidoId: updated.id, reason: "items-updated" });
    return ok(req, res, (await withRestaurantCashOrderNumber(prisma, [updated]))[0]);
  } catch (error) {
    if (error instanceof ProductionRoutingMissingError) {
      return fail(req, res, 422, "production_route_missing", error.message);
    }
    if (error instanceof CommerceError || error instanceof RestauranteEstoqueError) {
      return fail(req, res, 422, error.code, error.message);
    }
    throw error;
  }
}

export async function listProductionPoints(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const points = await prisma.restaurantePontoProducao.findMany({
    where: { contaId },
    orderBy: [{ ativo: "desc" }, { ordem: "asc" }, { nome: "asc" }],
    include: { roteamentos: { include: { Categoria: { select: { id: true, nome: true } } } } },
  });
  return ok(req, res, points);
}

export async function listProductionCategories(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  return ok(req, res, await prisma.produtoCategoria.findMany({
    where: { contaId, status: "ATIVO" }, orderBy: { nome: "asc" }, select: { id: true, nome: true },
  }));
}

export async function saveProductionPoint(req: Request, res: Response) {
  const parsed = pontoProducaoSchema.safeParse(req.body);
  if (!parsed.success) return validationFailure(req, res, parsed.error);
  const { contaId } = getCustomRequest(req).customData;
  const id = Number(req.params.id || 0);
  const current = id ? await prisma.restaurantePontoProducao.findFirst({ where: { id, contaId } }) : null;
  if (id && !current) return fail(req, res, 404, "production_point_not_found", "Ponto de producao nao encontrado.");
  if (current && parsed.data.version && parsed.data.version !== current.version) {
    return fail(req, res, 409, "version_conflict", "O ponto foi alterado em outra sessao.");
  }
  const categories = parsed.data.categoriaIds.length
    ? await prisma.produtoCategoria.findMany({ where: { contaId, id: { in: parsed.data.categoriaIds } }, select: { id: true } })
    : [];
  if (categories.length !== new Set(parsed.data.categoriaIds).size) {
    return fail(req, res, 422, "invalid_production_categories", "Uma ou mais categorias nao pertencem a esta conta.");
  }
  const { categoriaIds, version: _version, ...data } = parsed.data;
  const saved = await prisma.$transaction(async (tx) => {
    const point = current
      ? await tx.restaurantePontoProducao.update({ where: { id: current.id }, data: { ...data, version: { increment: 1 } } })
      : await tx.restaurantePontoProducao.create({ data: { ...data, contaId } });
    await tx.restauranteRoteamentoProducao.deleteMany({ where: { pontoId: point.id } });
    if (categoriaIds.length) await tx.restauranteRoteamentoProducao.createMany({
      data: categoriaIds.map((categoriaId) => ({ pontoId: point.id, categoriaId, obrigatorio: true })),
    });
    return tx.restaurantePontoProducao.findUniqueOrThrow({
      where: { id: point.id }, include: { roteamentos: { include: { Categoria: { select: { id: true, nome: true } } } } },
    });
  });
  notifyRestaurant(contaId, "kds", { pontoId: saved.id });
  return ok(req, res, saved, current ? 200 : 201);
}

export async function listKdsTickets(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const pontoId = Number(req.query.pontoId || 0);
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const tickets = await prisma.restauranteTicketProducao.findMany({
    where: {
      contaId,
      ...(pontoId ? { pontoId } : {}),
      Pedido: { is: { status: { not: "CANCELADO" } } },
      status: status && status !== "ATIVOS" ? status as any : { in: ["PENDENTE", "PREPARANDO", "PRONTO"] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 200,
    include: {
      Ponto: true,
      // O cabeçalho do ticket pode abrir os mesmos detalhes usados na tela de
      // pedidos. Incluímos o retrato completo aqui para não depender de uma
      // permissão adicional de PEDIDOS_VISUALIZAR para quem opera somente o KDS.
      Pedido: {
        select: {
          id: true,
          codigo: true,
          restauranteCaixaId: true,
          origem: true,
          status: true,
          producaoStatus: true,
          pagamentoStatus: true,
          entregaStatus: true,
          clienteNomeSnapshot: true,
          clienteTelefone: true,
          clienteEmail: true,
          enderecoSnapshotJson: true,
          pagamentoMetodoSnapshot: true,
          subtotal: true,
          frete: true,
          desconto: true,
          total: true,
          observacao: true,
          version: true,
          createdAt: true,
          Mesa: { select: { nome: true } },
          tickets: { select: { id: true, pontoId: true } },
          itens: true,
        },
      },
      itens: { include: { PedidoItem: true } },
    },
  });
  const pedidosVisuais = await withRestaurantCashOrderNumber(prisma, tickets.map((ticket) => ticket.Pedido));
  const pedidoPorId = new Map(pedidosVisuais.map((pedido) => [pedido.id, pedido]));
  return ok(req, res, tickets.map((ticket) => ({ ...ticket, Pedido: pedidoPorId.get(ticket.Pedido.id) || ticket.Pedido })));
}

export async function transitionKdsTicket(req: Request, res: Response) {
  const { contaId } = getCustomRequest(req).customData;
  const status = String(req.body?.status || "");
  const version = Number(req.body?.version);
  const ticket = await prisma.restauranteTicketProducao.findFirst({
    where: { id: Number(req.params.id), contaId },
    include: { Pedido: { select: { status: true } } },
  });
  if (!ticket) return fail(req, res, 404, "kds_ticket_not_found", "Ticket de producao nao encontrado.");
  if (ticket.Pedido.status === "CANCELADO") return fail(req, res, 422, "order_cancelled", "Este pedido foi cancelado.");
  if (!Number.isInteger(version) || version !== ticket.version) return fail(req, res, 409, "version_conflict", "O ticket foi alterado em outra sessao.");
  if (!(ticketTransitions[ticket.status] || []).includes(status)) {
    return fail(req, res, 422, "invalid_kds_transition", `Transicao de ${ticket.status} para ${status} nao permitida.`);
  }
  const data: any = { status, version: { increment: 1 } };
  if (status === "PREPARANDO") data.iniciadoAt = new Date();
  if (status === "PRONTO") data.prontoAt = new Date();
  if (status === "ENTREGUE") data.entregueAt = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.restauranteTicketProducao.updateMany({ where: { id: ticket.id, contaId, version }, data });
    if (!result.count) return null;
    await syncOrderProductionState(tx, contaId, ticket.pedidoId);
    return tx.restauranteTicketProducao.findUnique({
      where: { id: ticket.id },
      include: {
        Ponto: true,
        Pedido: {
          select: {
            id: true,
            codigo: true,
            restauranteCaixaId: true,
            origem: true,
            status: true,
            producaoStatus: true,
            pagamentoStatus: true,
            entregaStatus: true,
            clienteNomeSnapshot: true,
            clienteTelefone: true,
            clienteEmail: true,
            enderecoSnapshotJson: true,
            pagamentoMetodoSnapshot: true,
            subtotal: true,
            frete: true,
            desconto: true,
            total: true,
            observacao: true,
            version: true,
            createdAt: true,
            Mesa: { select: { nome: true } },
            tickets: { select: { id: true, pontoId: true } },
            itens: true,
          },
        },
        itens: { include: { PedidoItem: true } },
      },
    });
  });
  if (!updated) return fail(req, res, 409, "version_conflict", "O ticket foi alterado em outra sessao.");
  notifyRestaurant(contaId, "kds", { ticketId: ticket.id, pedidoId: ticket.pedidoId });
  notifyRestaurant(contaId, "pedido", { pedidoId: ticket.pedidoId });
  notifyRestaurantOrderWhatsApp(ticket.pedidoId, restaurantWhatsAppEventsForOrder(updated.Pedido));
  const pedidoVisual = (await withRestaurantCashOrderNumber(prisma, [updated.Pedido]))[0];
  return ok(req, res, { ...updated, Pedido: pedidoVisual });
}
