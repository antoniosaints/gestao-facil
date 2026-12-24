import { z } from "zod";
export const updateParametrosContaSchema = z.object(
  {
    AsaasApiKey: z
      .string({
        invalid_type_error: "O campo AsaasApiKey deve ser uma string",
      })
      .optional()
      .nullable(),
    AsaasApiSecret: z
      .string({
        invalid_type_error: "O campo AsaasApiSecret deve ser uma string",
      })
      .optional()
      .nullable(),
    AsaasEnv: z
      .string({
        invalid_type_error: "O campo AsaasEnv deve ser uma string",
      })
      .optional()
      .nullable(),
    emailAvisos: z
      .string({
        invalid_type_error: "O e-mail para avisos deve ser um texto",
      })
      .optional()
      .nullable(),
    emailNotificacoesAtivo: z.boolean().optional(),
    emailEventoEstoqueBaixo: z.boolean().optional(),
    emailEventoVencimentoFinanceiro: z.boolean().optional(),
    pushNotificacoesAtivo: z.boolean().optional(),
    pushEventoVencimentoFinanceiro: z.boolean().optional(),
    eventoEstoqueBaixo: z
      .boolean({
        invalid_type_error: "O campo eventoEstoqueBaixo deve ser um booleano",
      })
      .optional()
      .nullable(),
    eventoSangria: z
      .boolean({
        invalid_type_error: "O campo eventoSangria deve ser um booleano",
      })
      .optional()
      .nullable(),
    eventoVendaConcluida: z
      .boolean({
        invalid_type_error: "O campo eventoVendaConcluida deve ser um booleano",
      })
      .optional()
      .nullable(),
    eventoProdutoAlterado: z
      .boolean({
        invalid_type_error: "O campo eventoProdutoAlterado deve ser um booleano",
      })
      .optional()
      .nullable(),
    permitirLancamentoRetroativo: z
      .boolean({
        invalid_type_error: "O campo permitirLancamentoRetroativo deve ser um booleano",
      })
      .optional()
      .nullable(),
    permitirEfetivacaoFutura: z
      .boolean({
        invalid_type_error: "O campo permitirEfetivacaoFutura deve ser um booleano",
      })
      .optional()
      .nullable(),
    permitirTransferenciaContaFinanceira: z
      .boolean({
        invalid_type_error: "O campo permitirTransferenciaContaFinanceira deve ser um booleano",
      })
      .optional()
      .nullable(),
    permitirCriacaoCobranca: z
      .boolean({
        invalid_type_error: "O campo permitirCriacaoCobranca deve ser um booleano",
      })
      .optional()
      .nullable(),
    MercadoPagoApiKey: z
      .string({
        invalid_type_error: "O campo MercadoPagoApiKey deve ser uma string",
      })
      .optional()
      .nullable(),
    MercadoPagoEnv: z
      .string({
        invalid_type_error: "O campo MercadoPagoEnv deve ser uma string",
      })
      .optional()
      .nullable(),
    AbacatePayApiKey: z
      .string({
        invalid_type_error: "O campo AbacatePayApiKey deve ser uma string",
      })
      .optional()
      .nullable(),
    AbacatePaySecret: z
      .string({
        invalid_type_error: "O campo AbacatePaySecret deve ser uma string",
      })
      .optional()
      .nullable(),
    WhatsappAPIToken: z
      .string({
        invalid_type_error: "O campo WhatsappAPIToken deve ser uma string",
      })
      .optional()
      .nullable(),
    WhatsappAPISession: z
      .string({
        invalid_type_error: "O campo WhatsappAPISession deve ser uma string",
      })
      .optional()
      .nullable(),
    WhatsappAPINumber: z
      .string({
        invalid_type_error: "O campo WhatsappAPINumber deve ser uma string",
      })
      .optional()
      .nullable(),
    chavePix: z
      .string({
        invalid_type_error: "O campo chavePix deve ser uma string",
      })
      .optional()
      .nullable(),
    contaFinanceiraPadraoId: z.preprocess(
      (value) => (value === "" ? null : value),
      z
        .coerce
        .number({
          invalid_type_error: "O campo contaFinanceiraPadraoId deve ser um numero",
        })
        .int("O campo contaFinanceiraPadraoId deve ser um inteiro")
        .positive("A conta financeira padrao deve ser valida")
        .optional()
        .nullable(),
    ),
    menusVisiveis: z
      .array(
        z.string({
          invalid_type_error: "Os menus visiveis devem conter apenas textos",
        }),
        {
          invalid_type_error: "O campo menusVisiveis deve ser uma lista de textos",
        }
      )
      .optional()
      .nullable(),
    modeloPdv: z
      .enum(["BASICO", "PRO"], {
        invalid_type_error: "O modelo do PDV deve ser BASICO ou PRO",
      })
      .optional()
      .nullable(),
    osOcultarAssinatura: z
      .boolean({
        invalid_type_error: "O campo osOcultarAssinatura deve ser um booleano",
      })
      .optional()
      .nullable(),
    osLancamentoAutomatico: z
      .boolean({
        invalid_type_error: "O lancamento automatico das OS deve ser verdadeiro ou falso",
      })
      .optional()
      .nullable(),
    osCategoriaFinanceiraId: z.preprocess(
      (value) => (value === "" ? null : value),
      z.coerce
        .number({ invalid_type_error: "A categoria financeira das OS deve ser um numero" })
        .int("A categoria financeira das OS deve ser um inteiro")
        .positive("A categoria financeira das OS deve ser valida")
        .optional()
        .nullable(),
    ),
    osContaFinanceiraId: z.preprocess(
      (value) => (value === "" ? null : value),
      z.coerce
        .number({ invalid_type_error: "A conta financeira das OS deve ser um numero" })
        .int("A conta financeira das OS deve ser um inteiro")
        .positive("A conta financeira das OS deve ser valida")
        .optional()
        .nullable(),
    ),
    vendaLancamentoAutomatico: z
      .boolean({
        invalid_type_error: "O lancamento automatico das vendas deve ser verdadeiro ou falso",
      })
      .optional()
      .nullable(),
    vendaCategoriaFinanceiraId: z.preprocess(
      (value) => (value === "" ? null : value),
      z.coerce
        .number({ invalid_type_error: "A categoria financeira das vendas deve ser um numero" })
        .int("A categoria financeira das vendas deve ser um inteiro")
        .positive("A categoria financeira das vendas deve ser valida")
        .optional()
        .nullable(),
    ),
    vendaContaFinanceiraId: z.preprocess(
      (value) => (value === "" ? null : value),
      z.coerce
        .number({ invalid_type_error: "A conta financeira das vendas deve ser um numero" })
        .int("A conta financeira das vendas deve ser um inteiro")
        .positive("A conta financeira das vendas deve ser valida")
        .optional()
        .nullable(),
    ),
    temaPersonalizado: z
      .object({
        primariaLight: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Cor primaria clara invalida"),
        primariaDark: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Cor primaria escura invalida"),
        sidebarLight: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Cor da sidebar clara invalida"),
        sidebarDark: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Cor da sidebar escura invalida"),
        fundoLight: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Cor de fundo clara invalida"),
        fundoDark: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Cor de fundo escura invalida"),
        radius: z.string().max(12).optional().nullable(),
        fonte: z.string().max(40).optional().nullable(),
        tamanhoFonte: z.enum(["100%", "112.5%", "125%", "137.5%"]).optional().nullable(),
        bordaBadgeCell: z.boolean().optional().nullable(),
        baixaCor: z.boolean().optional().nullable(),
      })
      .optional()
      .nullable(),
    estiloUi: z.enum(["PADRAO", "CARDS", "SITE", "SIDEV2"]).optional().nullable(),
    estiloCarregamento: z.enum(["ATUAL", "ANIMADO"]).optional(),
    etiquetaModelos: z
      .array(
        z.object({
          id: z.string(),
          nome: z.string().max(120),
          papel: z.enum(["A4", "A5", "Letter", "CUSTOM"]),
          larguraPapelMm: z.number().positive().optional().nullable(),
          alturaPapelMm: z.number().positive().optional().nullable(),
          margemTopoMm: z.number().min(0),
          margemEsquerdaMm: z.number().min(0),
          colunas: z.number().int().positive(),
          linhas: z.number().int().positive(),
          larguraEtiquetaMm: z.number().positive(),
          alturaEtiquetaMm: z.number().positive(),
          espacamentoHorizontalMm: z.number().min(0),
          espacamentoVerticalMm: z.number().min(0),
          paddingMm: z.number().min(0),
          mostrarNome: z.boolean(),
          mostrarPreco: z.boolean(),
          mostrarCodigoTexto: z.boolean(),
          mostrarBorda: z.boolean(),
          fonteNomePt: z.number().positive(),
          fontePrecoPt: z.number().positive(),
          simbologia: z.enum(["code128", "ean13"]),
        }),
        {
          invalid_type_error:
            "O campo etiquetaModelos deve ser uma lista de modelos de etiqueta",
        }
      )
      .optional()
      .nullable(),
    whatsappNotificacoesAtivo: z
      .boolean({
        invalid_type_error: "O campo whatsappNotificacoesAtivo deve ser um booleano",
      })
      .optional()
      .nullable(),
    whatsappNotificacoesInstanciaId: z
      .number({
        invalid_type_error: "O campo whatsappNotificacoesInstanciaId deve ser um numero",
      })
      .int("O campo whatsappNotificacoesInstanciaId deve ser um numero inteiro")
      .positive("Selecione uma instancia de WhatsApp valida")
      .optional()
      .nullable(),
    whatsappEventoNovaVenda: z.boolean().optional().nullable(),
    whatsappEventoVendaConcluida: z.boolean().optional().nullable(),
    whatsappEventoEstoqueBaixo: z.boolean().optional().nullable(),
    whatsappEventoProdutoAlterado: z.boolean().optional().nullable(),
    whatsappEventoSangria: z.boolean().optional().nullable(),
    whatsappEventoVencimentoFinanceiro: z.boolean().optional().nullable(),
    whatsappEventoNovaOs: z.boolean().optional().nullable(),
    whatsappEventoNovoLancamento: z.boolean().optional().nullable(),
    whatsappEventoNovoCliente: z.boolean().optional().nullable(),
    whatsappEventoComandaFaturada: z.boolean().optional().nullable(),
    whatsappEventoCaixaAberto: z.boolean().optional().nullable(),
    whatsappEventoCaixaFechado: z.boolean().optional().nullable(),
    financeiroVencimentosNotificacoesAtivo: z.boolean().optional().nullable(),
  },
  {
    required_error: "Informe os parâmetros da conta",
    invalid_type_error:
      "A requisição espera um objeto JSON com os parâmetros a serem atualizados",
  }
);
export const updateContaSchema = z.object(
  {
    nome: z.string({
      invalid_type_error: "O campo nome deve ser uma string",
      required_error: "O campo nome é obrigatório",
    }),
    tipo: z.string({
      invalid_type_error: "O campo tipo deve ser uma string",
      required_error: "O campo tipo é obrigatório",
    }),
    documento: z.string({
      invalid_type_error: "O campo documento deve ser uma string",
      required_error: "O campo documento é obrigatório",
    }),
    telefone: z
      .string({
        invalid_type_error: "O campo telefone deve ser uma string",
      })
      .optional()
      .nullable(),
    dicasNovidades: z
      .boolean({
        invalid_type_error: "O campo dicasNovidades deve ser um booleano",
      })
      .optional()
      .nullable(),
    endereco: z
      .string({
        invalid_type_error: "O campo endereco deve ser uma string",
      })
      .optional()
      .nullable(),
    nomeFantasia: z
      .string({
        invalid_type_error: "O campo nomeFantasia deve ser uma string",
      })
      .optional()
      .nullable(),
    cep: z
      .string({
        invalid_type_error: "O campo cep deve ser uma string",
      })
      .optional()
      .nullable(),
    emailAvisos: z
      .string({
        invalid_type_error: "O campo emailAvisos deve ser uma string",
      })
      .optional()
      .nullable(),
  },
  {
    required_error: "Informe os dados da conta",
    invalid_type_error:
      "A requisição espera um objeto JSON com os dados a serem atualizados",
  }
);
