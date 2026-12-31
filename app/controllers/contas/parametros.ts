import { Request, Response } from "express";
import { handleError } from "../../utils/handleError";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { prisma } from "../../utils/prisma";
import { ResponseHandler } from "../../utils/response";
import { updateParametrosContaSchema } from "../../schemas/contas";
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import { enqueuePushNotification } from "../../services/pushNotificationQueueService";
import { ensureTenantAbacatePayWebhook } from "../../services/financeiro/abacatePayWebhookService";
import { syncAuthenticatedSessionCaches } from "../../services/session/accountSessionCacheService";
import { sendSessionUpdated } from "../../hooks/contas/socket";
import {
  canManageMenuVisibility,
  normalizeVisibleMenuKeys,
} from "../../services/contas/menuVisibilityPolicy";
import { contaHasActiveModule } from "../../services/contas/storeModulesService";
import { hasPermission } from "../../helpers/userPermission";
import { canConfigureWhatsAppNotifications } from "../../services/notifications/whatsappNotificationPolicy";
import { mergeTemaPersonalizado } from "../../services/site/siteConfigService";
import { enqueueWhatsAppNotificationByPreference } from "../../services/notifications/whatsappNotificationQueueService";
import { notificationEmailSchema, pushEventFields } from "../../services/notifications/notificationChannelPolicy";

const WHATSAPP_NOTIFICATION_PARAM_FIELDS = [
  "whatsappNotificacoesAtivo",
  "whatsappNotificacoesInstanciaId",
  "whatsappEventoNovaVenda",
  "whatsappEventoVendaConcluida",
  "whatsappEventoEstoqueBaixo",
  "whatsappEventoProdutoAlterado",
  "whatsappEventoSangria",
  "whatsappEventoVencimentoFinanceiro",
  "whatsappEventoNovaOs",
  "whatsappEventoNovoLancamento",
  "whatsappEventoNovoCliente",
  "whatsappEventoComandaFaturada",
  "whatsappEventoCaixaAberto",
  "whatsappEventoCaixaFechado",
] as const;

export const saveParametros = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    const body = updateParametrosContaSchema.safeParse(req.body);

    if (!body.success) {
      return res.status(400).json({
        status: 400,
        message: body.error.issues[0].message,
        data: null,
      });
    }

    if (customData.permissoes && !customData.permissoes.includes('configuracoes:gerenciar_integracoes') && Object.entries(body.data).some(([key, value]) => value !== undefined && /ApiKey|APIToken|ApiSecret|PaySecret/.test(key))) {
      return res.status(403).json({ code: 'permission_denied', message: 'Você não pode alterar as credenciais das integrações.' });
    }

    const isUpdatingMenuVisibility = Object.prototype.hasOwnProperty.call(
      req.body,
      "menusVisiveis"
    );
    const isUpdatingWhatsAppNotifications = WHATSAPP_NOTIFICATION_PARAM_FIELDS.some((field) =>
      Object.prototype.hasOwnProperty.call(req.body, field)
    );
    const channelSettings = {
      emailNotificacoesAtivo: body.data.emailNotificacoesAtivo,
      emailEventoEstoqueBaixo: body.data.emailEventoEstoqueBaixo,
      emailEventoVencimentoFinanceiro: body.data.emailEventoVencimentoFinanceiro,
      pushNotificacoesAtivo: body.data.pushNotificacoesAtivo,
      pushEventoVencimentoFinanceiro: body.data.pushEventoVencimentoFinanceiro,
    };
    const isUpdatingNotifications = isUpdatingWhatsAppNotifications ||
      Object.values(channelSettings).some((value) => value !== undefined) ||
      Object.values(pushEventFields).some((field) => body.data[field] !== undefined) ||
      body.data.emailAvisos !== undefined || body.data.financeiroVencimentosNotificacoesAtivo !== undefined;
    const menusVisiveis = normalizeVisibleMenuKeys(body.data.menusVisiveis);

    if (isUpdatingNotifications && !(await hasPermission(customData, 4))) {
      return ResponseHandler(res, "Apenas administradores podem alterar as notificações da conta.", null, 403);
    }

    if (
      body.data.emailNotificacoesAtivo !== false &&
      (body.data.emailNotificacoesAtivo === true || body.data.emailAvisos !== undefined)
    ) {
      const current = await prisma.parametrosConta.findUnique({
        where: { contaId: customData.contaId },
        select: { emailNotificacoesAtivo: true, emailAvisos: true },
      });
      const recipient = body.data.emailAvisos === undefined ? current?.emailAvisos : body.data.emailAvisos;
      if ((body.data.emailNotificacoesAtivo ?? current?.emailNotificacoesAtivo) && !notificationEmailSchema.safeParse(recipient).success) {
        return ResponseHandler(res, "Informe um e-mail válido para ativar os avisos por e-mail.", null, 400);
      }
    }

    if (body.data.estiloCarregamento !== undefined && !(await hasPermission(customData, 4))) {
      return ResponseHandler(
        res,
        "Apenas administradores podem alterar o carregamento entre páginas.",
        null,
        403
      );
    }

    if (isUpdatingMenuVisibility) {
      const usuario = await prisma.usuarios.findFirst({
        where: {
          id: customData.userId,
          contaId: customData.contaId,
        },
        select: {
          permissao: true,
        },
      });

      if (!canManageMenuVisibility(usuario?.permissao)) {
        return ResponseHandler(
          res,
          "Apenas o usuario root pode alterar a exibicao dos menus.",
          null,
          403
        );
      }
    }

    if (isUpdatingWhatsAppNotifications) {
      const { whatsappNotificacoesAtivo: enabled, whatsappNotificacoesInstanciaId: instanceId } = body.data;
      const current = enabled === undefined || (enabled === true && instanceId === undefined)
        ? await prisma.parametrosConta.findUnique({
            where: { contaId: customData.contaId },
            select: { whatsappNotificacoesAtivo: true, whatsappNotificacoesInstanciaId: true },
          })
        : null;
      if ((enabled === undefined ? current?.whatsappNotificacoesAtivo : enabled) === true) {
        const selectedId = instanceId === undefined ? current?.whatsappNotificacoesInstanciaId : instanceId;
        const [moduleActive, selectedInstance] = await Promise.all([
          contaHasActiveModule(customData.contaId, "whatsapp"),
          selectedId
            ? prisma.whatsAppInstancia.findFirst({
                where: { id: selectedId, contaId: customData.contaId, ativo: true },
                select: { id: true },
              })
            : Promise.resolve(null),
        ]);
        const validation = canConfigureWhatsAppNotifications({
          enabled: true,
          moduleActive,
          hasInstance: Boolean(selectedInstance),
        });
        if (!validation.ok) {
          return ResponseHandler(res, validation.reason, null, 400);
        }
      }
    }

    if (body.data.contaFinanceiraPadraoId) {
      const contaFinanceira = await prisma.contasFinanceiro.findFirst({
        where: {
          id: body.data.contaFinanceiraPadraoId,
          contaId: customData.contaId,
        },
        select: { id: true },
      });

      if (!contaFinanceira) {
        return ResponseHandler(
          res,
          "Conta financeira padrao invalida para esta conta.",
          null,
          400
        );
      }
    }

    // temaPersonalizado divide o mesmo JSON com a configuração do site público
    // (chave sitePublico), então precisa ser mesclado em vez de sobrescrito.
    const temaPersonalizado = await mergeTemaPersonalizado(
      customData.contaId,
      body.data.temaPersonalizado as Record<string, unknown> | null | undefined,
    );

    const parametros = await prisma.parametrosConta.upsert({
      where: {
        contaId: customData.contaId,
      },
      create: {
        contaId: customData.contaId,
        ...channelSettings,
        AsaasApiKey: body.data.AsaasApiKey,
        AsaasApiSecret: body.data.AsaasApiSecret,
        AsaasEnv: body.data.AsaasEnv,
        eventoEstoqueBaixo: body.data.eventoEstoqueBaixo,
        eventoSangria: body.data.eventoSangria,
        emailAvisos: body.data.emailAvisos,
        eventoVendaConcluida: body.data.eventoVendaConcluida,
        eventoProdutoAlterado: body.data.eventoProdutoAlterado,
        permitirLancamentoRetroativo: body.data.permitirLancamentoRetroativo,
        permitirEfetivacaoFutura: body.data.permitirEfetivacaoFutura,
        permitirTransferenciaContaFinanceira: body.data.permitirTransferenciaContaFinanceira,
        permitirCriacaoCobranca: body.data.permitirCriacaoCobranca,
        ...({ contaFinanceiraPadraoId: body.data.contaFinanceiraPadraoId } as any),
        ...({
          vendaLancamentoAutomatico: body.data.vendaLancamentoAutomatico,
          vendaCategoriaFinanceiraId: body.data.vendaCategoriaFinanceiraId,
          vendaContaFinanceiraId: body.data.vendaContaFinanceiraId,
        } as any),
        modeloPdv: body.data.modeloPdv,
        ...({
          osOcultarAssinatura: body.data.osOcultarAssinatura,
          osLancamentoAutomatico: body.data.osLancamentoAutomatico,
          osCategoriaFinanceiraId: body.data.osCategoriaFinanceiraId,
          osContaFinanceiraId: body.data.osContaFinanceiraId,
        } as any),
        temaPersonalizado: temaPersonalizado as any,
        estiloUi: body.data.estiloUi,
        estiloCarregamento: body.data.estiloCarregamento,
        MercadoPagoApiKey: body.data.MercadoPagoApiKey,
        MercadoPagoEnv: body.data.MercadoPagoEnv,
        AbacatePayApiKey: body.data.AbacatePayApiKey,
        AbacatePaySecret: body.data.AbacatePaySecret,
        WhatsappAPIToken: body.data.WhatsappAPIToken,
        WhatsappAPISession: body.data.WhatsappAPISession,
        WhatsappAPINumber: body.data.WhatsappAPINumber,
        chavePix: body.data.chavePix,
        whatsappNotificacoesAtivo: body.data.whatsappNotificacoesAtivo,
        whatsappNotificacoesInstanciaId: body.data.whatsappNotificacoesInstanciaId,
        whatsappEventoNovaVenda: body.data.whatsappEventoNovaVenda,
        whatsappEventoVendaConcluida: body.data.whatsappEventoVendaConcluida,
        whatsappEventoEstoqueBaixo: body.data.whatsappEventoEstoqueBaixo,
        whatsappEventoProdutoAlterado: body.data.whatsappEventoProdutoAlterado,
        whatsappEventoSangria: body.data.whatsappEventoSangria,
        whatsappEventoVencimentoFinanceiro: body.data.whatsappEventoVencimentoFinanceiro,
        whatsappEventoNovaOs: body.data.whatsappEventoNovaOs,
        whatsappEventoNovoLancamento: body.data.whatsappEventoNovoLancamento,
        whatsappEventoNovoCliente: body.data.whatsappEventoNovoCliente,
        whatsappEventoComandaFaturada: body.data.whatsappEventoComandaFaturada,
        whatsappEventoCaixaAberto: body.data.whatsappEventoCaixaAberto,
        whatsappEventoCaixaFechado: body.data.whatsappEventoCaixaFechado,
        financeiroVencimentosNotificacoesAtivo: body.data.financeiroVencimentosNotificacoesAtivo,
        ...({ etiquetaModelos: body.data.etiquetaModelos } as any),
        ...(isUpdatingMenuVisibility ? { menusVisiveis } : {} as any),
      },
      update: {
        ...channelSettings,
        AsaasApiKey: body.data.AsaasApiKey,
        AsaasApiSecret: body.data.AsaasApiSecret,
        AsaasEnv: body.data.AsaasEnv,
        emailAvisos: body.data.emailAvisos,
        eventoEstoqueBaixo: body.data.eventoEstoqueBaixo,
        eventoSangria: body.data.eventoSangria,
        eventoVendaConcluida: body.data.eventoVendaConcluida,
        eventoProdutoAlterado: body.data.eventoProdutoAlterado,
        permitirLancamentoRetroativo: body.data.permitirLancamentoRetroativo,
        permitirEfetivacaoFutura: body.data.permitirEfetivacaoFutura,
        permitirTransferenciaContaFinanceira: body.data.permitirTransferenciaContaFinanceira,
        permitirCriacaoCobranca: body.data.permitirCriacaoCobranca,
        ...({ contaFinanceiraPadraoId: body.data.contaFinanceiraPadraoId } as any),
        ...({
          vendaLancamentoAutomatico: body.data.vendaLancamentoAutomatico,
          vendaCategoriaFinanceiraId: body.data.vendaCategoriaFinanceiraId,
          vendaContaFinanceiraId: body.data.vendaContaFinanceiraId,
        } as any),
        modeloPdv: body.data.modeloPdv,
        ...({
          osOcultarAssinatura: body.data.osOcultarAssinatura,
          osLancamentoAutomatico: body.data.osLancamentoAutomatico,
          osCategoriaFinanceiraId: body.data.osCategoriaFinanceiraId,
          osContaFinanceiraId: body.data.osContaFinanceiraId,
        } as any),
        temaPersonalizado: temaPersonalizado as any,
        estiloUi: body.data.estiloUi,
        estiloCarregamento: body.data.estiloCarregamento,
        MercadoPagoApiKey: body.data.MercadoPagoApiKey,
        MercadoPagoEnv: body.data.MercadoPagoEnv,
        AbacatePayApiKey: body.data.AbacatePayApiKey,
        AbacatePaySecret: body.data.AbacatePaySecret,
        WhatsappAPIToken: body.data.WhatsappAPIToken,
        WhatsappAPISession: body.data.WhatsappAPISession,
        WhatsappAPINumber: body.data.WhatsappAPINumber,
        chavePix: body.data.chavePix,
        whatsappNotificacoesAtivo: body.data.whatsappNotificacoesAtivo,
        whatsappNotificacoesInstanciaId: body.data.whatsappNotificacoesInstanciaId,
        whatsappEventoNovaVenda: body.data.whatsappEventoNovaVenda,
        whatsappEventoVendaConcluida: body.data.whatsappEventoVendaConcluida,
        whatsappEventoEstoqueBaixo: body.data.whatsappEventoEstoqueBaixo,
        whatsappEventoProdutoAlterado: body.data.whatsappEventoProdutoAlterado,
        whatsappEventoSangria: body.data.whatsappEventoSangria,
        whatsappEventoVencimentoFinanceiro: body.data.whatsappEventoVencimentoFinanceiro,
        whatsappEventoNovaOs: body.data.whatsappEventoNovaOs,
        whatsappEventoNovoLancamento: body.data.whatsappEventoNovoLancamento,
        whatsappEventoNovoCliente: body.data.whatsappEventoNovoCliente,
        whatsappEventoComandaFaturada: body.data.whatsappEventoComandaFaturada,
        whatsappEventoCaixaAberto: body.data.whatsappEventoCaixaAberto,
        whatsappEventoCaixaFechado: body.data.whatsappEventoCaixaFechado,
        financeiroVencimentosNotificacoesAtivo: body.data.financeiroVencimentosNotificacoesAtivo,
        ...({ etiquetaModelos: body.data.etiquetaModelos } as any),
        ...(isUpdatingMenuVisibility ? { menusVisiveis } : {} as any),
      },
    });

    let abacatePayWebhookStatus: string | null = null;

    if (parametros.AbacatePayApiKey && parametros.AbacatePaySecret) {
      try {
        const webhookResult = await ensureTenantAbacatePayWebhook({
          contaId: customData.contaId,
          apiKey: parametros.AbacatePayApiKey,
          secret: parametros.AbacatePaySecret,
        });
        abacatePayWebhookStatus = webhookResult.reason;
      } catch (webhookError) {
        console.warn(
          `Falha ao sincronizar webhook AbacatePay da conta ${customData.contaId}:`,
          webhookError,
        );
        abacatePayWebhookStatus = "sync-failed";
      }
    }

    await syncAuthenticatedSessionCaches(customData.contaId, customData.userId);
    sendSessionUpdated(customData.contaId, {
      reason: "parametros-conta-atualizados",
      contaId: customData.contaId,
    });

    return ResponseHandler(res, "Parametros salvos com sucesso!", {
      ...parametros,
      abacatePayWebhookStatus,
    });
  } catch (err: any) {
    console.log(err);
    handleError(res, err);
  }
};

export const getParametros = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    const parametros = await prisma.parametrosConta.findFirst({
      where: {
        contaId: customData.contaId,
      },
    });
    const visible = parametros && !customData.permissoes?.includes('configuracoes:visualizar')
      ? Object.fromEntries(Object.entries(parametros).filter(([key]) => [
        'permitirLancamentoRetroativo', 'permitirEfetivacaoFutura', 'permitirTransferenciaContaFinanceira',
        'permitirCriacaoCobranca', 'vendaLancamentoAutomatico', 'osLancamentoAutomatico',
        'menusVisiveis', 'estiloUi', 'estiloCarregamento', 'temaPersonalizado', 'tourOnboardingConcluido',
      ].includes(key))) : parametros;
    if (visible && customData.permissoes && !customData.permissoes.includes('configuracoes:gerenciar_integracoes')) {
      for (const key of ['MercadoPagoApiKey','AbacatePayApiKey','AbacatePaySecret','WhatsappAPIToken','AsaasApiKey','AsaasApiSecret']) delete (visible as Record<string, unknown>)[key];
    }
    return ResponseHandler(res, "Parametros encontrados!", visible || {});
  } catch (err: any) {
    console.log(err);
    handleError(res, err);
  }
};

// Marca o tour de boas-vindas como concluído para a conta. Endpoint dedicado e mínimo:
// faz upsert só desse flag, sem passar pelo zod/upsert gigante de saveParametros. A leitura
// volta de graça em getParametros (retorna a linha inteira).
export const concluirTourOnboarding = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await prisma.parametrosConta.upsert({
      where: { contaId: customData.contaId },
      create: {
        contaId: customData.contaId,
        tourOnboardingConcluido: true,
      },
      update: {
        tourOnboardingConcluido: true,
      },
    });
    return ResponseHandler(res, "Tour concluído!", { tourOnboardingConcluido: true });
  } catch (err: any) {
    console.log(err);
    handleError(res, err);
  }
};

export const getWhatsappNotificationInstances = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    const isAdmin = await hasPermission(customData, 4);
    if (!isAdmin) {
      return ResponseHandler(
        res,
        "Apenas administradores podem configurar notificacoes por WhatsApp.",
        null,
        403
      );
    }

    const moduleActive = await contaHasActiveModule(customData.contaId, "whatsapp");
    if (!moduleActive) {
      return ResponseHandler(res, "Modulo WhatsApp inativo.", []);
    }

    const instances = await prisma.whatsAppInstancia.findMany({
      where: {
        contaId: customData.contaId,
        ativo: true,
      },
      select: {
        id: true,
        nome: true,
        instanceId: true,
        status: true,
        numeroConectado: true,
        ativo: true,
        lastSyncAt: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return ResponseHandler(res, "Instancias WhatsApp encontradas.", instances);
  } catch (err: any) {
    console.log(err);
    handleError(res, err);
  }
};

export const getDetalhePublico = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const id = req.query.id;
    if (!id || isNaN(Number(id)))
      res.status(400).json({
        status: 400,
        message: "Informe os dados necessários para o cadastro.",
        data: null,
      });

    // O tema salvo em Aparência fica em ParametrosConta (um registro único por
    // conta). Consultá-lo diretamente evita a página pública cair na paleta azul
    // padrão por uma relação parcialmente carregada.
    const [conta, parametros] = await Promise.all([
      prisma.contas.findFirst({
        where: { id: Number(id) },
        select: {
          id: true,
          nome: true,
          profile: true,
          telefone: true,
          nomeFantasia: true,
          documento: true,
        },
      }),
      prisma.parametrosConta.findUnique({
        where: { contaId: Number(id) },
        select: { temaPersonalizado: true },
      }),
    ]);
    if (!conta)
      res.status(400).json({
        status: 400,
        message: "Nenhuma conta foi encontrada.",
        data: null,
      });

    return ResponseHandler(res, "Detalhe público encontrado!", {
      ...conta,
      temaPersonalizado: parametros?.temaPersonalizado ?? null,
    });
  } catch (err: any) {
    console.log(err);
    handleError(res, err);
  }
};

export const savePublicoCliente = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const body = req.body;
    const grants = getCustomRequest(req).customData.permissoes;
    if (grants && !grants.includes('configuracoes:gerenciar_integracoes') && Object.keys(body?.data ?? {}).some(key => /ApiKey|APIToken|ApiSecret|PaySecret/.test(key))) return res.status(403).json({ message: 'Você não pode alterar as credenciais das integrações.' });
    if (!body || !body.contaId) {
      return res.status(400).json({
        status: 400,
        message: "Informe os dados necessários para o cadastro.",
        data: null,
      });
    }
    if (!body.nome) {
      return res.status(400).json({
        status: 400,
        message: "O Campo nome é essencial.",
        data: null,
      });
    }
    const contaExists = await prisma.contas.findFirst({
      where: {
        id: Number(body.contaId),
      },
      include: {
        ParametrosConta: true,
      },
    });

    if (!contaExists) {
      return res.status(400).json({
        status: 400,
        message: "Não é possível se cadastrar nesse link.",
        data: null,
      });
    }

    if (contaExists.ParametrosConta) {
      const parametros = contaExists.ParametrosConta[0];
      if (!parametros.linkPublicoAtivo) {
        return res.status(400).json({
          status: 400,
          message:
            "O link publico está desativado, verifique com o administrador do sistema.",
          data: null,
        });
      }
      if (
        parametros.linkPublicoAtivo &&
        parametros.cadastrosPermitidosLinkPublico! <= 0
      ) {
        return res.status(400).json({
          status: 400,
          message: "Limite de cadastros atingido.",
          data: null,
        });
      }
    }

    const cliente = await prisma.clientesFornecedores.create({
      data: {
        Uid: gerarIdUnicoComMetaFinal("CLI"),
        status: "ATIVO",
        contaId: Number(body.contaId),
        nome: body.nome,
        email: body.email,
        telefone: body.telefone,
        whastapp: body.whastapp,
        cep: body.cep,
        estado: body.estado,
        cidade: body.cidade,
        endereco: body.endereco,
        observacaos: body.observacao,
      },
    });

    if (cliente) {
      if (
        contaExists.ParametrosConta &&
        contaExists.ParametrosConta[0].cadastrosPermitidosLinkPublico &&
        contaExists.ParametrosConta[0].cadastrosPermitidosLinkPublico > 0
      ) {
        await prisma.parametrosConta.update({
          where: {
            contaId: Number(body.contaId),
          },
          data: {
            cadastrosPermitidosLinkPublico: {
              decrement: 1,
            },
          },
        });
      }
    }

    await enqueuePushNotification(
      {
        body: `O cliente ${cliente.nome} se cadastrou via link público`,
        title: "Novo Cadastro via link",
      },
      Number(body.contaId),
      true
    );

    await enqueueWhatsAppNotificationByPreference(
      "NOVO_CLIENTE",
      {
        title: "🎉Novo cliente.",
        body: `O cliente *${cliente.nome}* se cadastrou via link publico, acesse o sistema para mais detalhes.`,
      },
      Number(body.contaId)
    );

    return ResponseHandler(res, "Seu cadastro foi realizado com sucesso!", {
      id: cliente.Uid,
      status: 200,
    });
  } catch (err: any) {
    console.log(err);
    handleError(res, err);
  }
};

export const gerenciarLinkPublicoCliente = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    if (!req.body) {
      return res.status(400).json({
        status: 400,
        message: "Informe os dados necessários para o cadastro.",
        data: null,
      });
    }
    const parametros = await prisma.parametrosConta.upsert({
      where: {
        contaId: customData.contaId,
      },
      create: {
        contaId: customData.contaId,
        cadastrosPermitidosLinkPublico: Number(req.body.quantidade),
        linkPublicoAtivo: req.body.ativo,
      },
      update: {
        contaId: customData.contaId,
        cadastrosPermitidosLinkPublico: Number(req.body.quantidade),
        linkPublicoAtivo: req.body.ativo,
      },
    });

    return ResponseHandler(res, "Parametros salvos com sucesso!", parametros);
  } catch (err: any) {
    console.log(err);
    handleError(res, err);
  }
};
