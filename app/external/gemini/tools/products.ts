import { searchCoreIaProducts } from "../../../services/ia/coreIaProductSearch";
import { FunctionDeclaration, SchemaType } from "@google/generative-ai";
import { prisma } from "../../../utils/prisma";
import { hasPermission } from "../../../helpers/userPermission";
import { gerarIdUnicoComMetaFinal } from "../../../helpers/generateUUID";
import { CustomData } from "../../../helpers/getCustomRequest";

// Normaliza um texto para compor um SKU (sem acentos, só alfanumérico, maiúsculo).
function normalizarParteSku(texto: string, max: number): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase()
    .slice(0, max);
}

// Gera um SKU único para a conta (mesmo padrão do cadastro normal de produtos).
async function gerarSkuUnicoTool(tx: any, contaId: number, nome: string): Promise<string> {
  const prefixo = normalizarParteSku(nome, 6) || "SKU";
  for (let i = 0; i < 25; i++) {
    const sufixo = Math.random().toString(36).slice(2, 6).toUpperCase();
    const codigo = `${prefixo}-${sufixo}`;
    const existente = await tx.produto.findFirst({ where: { contaId, codigo }, select: { id: true } });
    if (!existente) return codigo;
  }
  return `${prefixo}-${Date.now().toString(36).toUpperCase()}`;
}

export const systemFunctionsProdutosIA = {
  getProdutosSistema: async (
    args: { product?: string },
    request: CustomData,
  ) => {
    const auth = await hasPermission(request, 3);
    if (!auth)
      return {
        response: {
          error: "Acesso negado, informe o usuario que ele não tem permissão!",
        },
      };
    const result = await searchCoreIaProducts(prisma, request.contaId, String(args?.product || ""));
    return {
      ...result,
      encontrado: result.produtos.length > 0,
      totalRetornado: result.produtos.length,
      mensagem: result.buscaIncompleta
        ? "Há mais resultados ou a busca precisa ser refinada. Não afirme que o produto não existe; peça nome, variante ou código mais específico."
        : result.produtos.length ? "Produtos encontrados no catálogo. Estoque zero não significa produto inexistente."
        : "Nenhum produto corresponde aos termos consultados nesta conta. Peça outra descrição ou código antes de sugerir cadastro.",
    };
  },
  getProdutoReposicao: async (
    args: { produto: string },
    request: CustomData,
  ) => {
    const result = await searchCoreIaProducts(prisma, request.contaId, String(args?.produto || ""));
    return {
      response: result.produtos,
      buscaIncompleta: result.buscaIncompleta,
      mensagem: "Use o produto e a variante retornados. Havendo mais de uma opção ou busca incompleta, peça a escolha antes de repor estoque.",
    };
  },
  createProdutoNovo: async (
    args: { nome: string; preco: number; estoque: number; minimo: number },
    request: CustomData,
  ) => {
    const auth = await hasPermission(request, 3);
    if (!auth)
      return {
        response: {
          error: "Acesso negado, informe o usuario que ele não tem permissão!",
        },
      };

    // Validação básica dos argumentos vindos da IA.
    const nome = String(args.nome || "").trim();
    if (!nome) return { response: { error: "Informe o nome do produto." } };
    const preco = Number(args.preco);
    if (!Number.isFinite(preco) || preco < 0) {
      return { response: { error: "Informe um preço válido (maior ou igual a zero)." } };
    }
    const estoque = Number(args.estoque) || 0;
    const minimo = Number(args.minimo) || 0;

    // Todo produto é uma variante de um ProdutoBase. Criamos os dois numa transação (mesmo
    // fluxo do cadastro normal), senão a variante fica órfã e quebra a listagem de produtos.
    const response = await prisma.$transaction(async (tx) => {
      const base = await tx.produtoBase.create({
        data: {
          Uid: gerarIdUnicoComMetaFinal("PB"),
          contaId: request.contaId,
          nome,
        },
      });

      const codigo = await gerarSkuUnicoTool(tx, request.contaId, nome);

      return tx.produto.create({
        data: {
          Uid: gerarIdUnicoComMetaFinal("PRO"),
          contaId: request.contaId,
          produtoBaseId: base.id,
          nome,
          nomeVariante: "Padrão",
          ehPadrao: true,
          preco,
          estoque,
          minimo,
          codigo,
          unidade: "un",
          controlaEstoque: true,
          entradas: true,
          saidas: true,
        },
        select: { id: true, nome: true, preco: true, estoque: true, minimo: true, codigo: true },
      });
    });

    return { response: { ...response, mensagem: "Produto criado com sucesso." } };
  },
  createReposicaoEstoqueProduto: async (
    args: {
      idProduto: number;
      quantidade: number;
      valor?: number;
      nota?: string;
    },
    request: CustomData,
  ) => {
    const auth = await hasPermission(request, 4);
    if (!auth)
      return {
        response: {
          error: "Acesso negado, informe o usuario que ele não tem permissão!",
        },
      };
    // Garante que o produto é da conta antes de mexer no estoque.
    const produto = await prisma.produto.findFirst({
      where: { id: args.idProduto, contaId: request.contaId },
      select: { id: true },
    });
    if (!produto) {
      return { response: { error: "Produto não encontrado para esta conta." } };
    }
    if (!Number.isFinite(args.quantidade) || args.quantidade <= 0) {
      return { response: { error: "Informe uma quantidade maior que zero." } };
    }

    // Incremento de estoque + registro da movimentação numa transação (consistência).
    const [response, reposicao] = await prisma.$transaction([
      prisma.produto.update({
        where: { id: args.idProduto },
        data: { estoque: { increment: args.quantidade } },
      }),
      prisma.movimentacoesEstoque.create({
        data: {
          contaId: request.contaId,
          produtoId: args.idProduto,
          tipo: "ENTRADA",
          status: "CONCLUIDO",
          quantidade: args.quantidade,
          data: new Date(),
          notaFiscal: args.nota,
          custo: args.valor || 0,
        },
      }),
    ]);
    return {
      response,
      reposicao,
    };
  },
};

export const toolsProducts: FunctionDeclaration[] = [
  {
    name: "getProdutosSistema",
    description:
      "Consulta produtos por termos do nome, variante, nome do produto base, SKU ou código, aceitando acentos e espaços diferentes. Use esta consulta também quando o usuário informar apenas um nome como ssd 240gb. Produtos com estoque zero continuam existentes. Peça o nome apenas se o usuário quiser um produto específico. Responda em texto curto ou bullets, sem tabela, e não mostre o ID do produto ao usuário.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        product: {
          type: SchemaType.STRING,
          description:
            "Nome do produto, é opcional para casos de busca por nome",
        },
      },
    },
  },
  {
    name: "getProdutoReposicao",
    description: `Busca um produto do sistema pelo nome para que possa ser usado o ID dele na funcao de reposicao de estoque, 
        caso tenha mais de um resultado, confirmar com o usuario qual produto é o correto.`,
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        produto: {
          type: SchemaType.STRING,
          description: "Nome do produto",
        },
      },
      required: ["produto"],
    },
  },
  {
    name: "createReposicaoEstoqueProduto",
    description: `Prepara a revisão de uma entrada de estoque para um produto existente. Use o produto e a quantidade já informados na conversa, inclusive quando o usuário responder apenas a quantidade após você oferecer a reposição. Informe produto com o nome ou código já mencionado: o servidor recupera o ID no catálogo e valida ambiguidades. Não invente IDs nem peça o nome novamente quando já conhecido. Use idProduto somente se ele veio de uma consulta real nesta mensagem. Havendo várias opções, peça apenas a escolha preservando a quantidade. Produto e quantidade bastam: custo unitário e nota fiscal são opcionais e devem ser omitidos quando não informados. Nunca use o preço de venda como custo de entrada. Não execute nem afirme que houve reposição antes da confirmação na revisão.`,
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        produto: {
          type: SchemaType.STRING,
          description: "Nome, variante ou código do produto informado na conversa. Preferível ao ID; resolvido no catálogo antes da revisão.",
        },
        idProduto: {
          type: SchemaType.NUMBER,
          description: "ID opcional retornado por uma consulta real. Não invente nem reutilize um ID ausente do histórico; informe produto pelo nome ou código.",
        },
        quantidade: {
          type: SchemaType.NUMBER,
          description: "Quantidade de produtos para serem repostos",
        },
        valor: {
          type: SchemaType.NUMBER,
          description: "Valor por unidade reposta",
        },
        nota: {
          type: SchemaType.STRING,
          description: "Número da Nota fiscal",
        },
      },
      required: ["quantidade"],
    },
  },
  {
    name: "createProdutoNovo",
    description: `Cria um novo produto no sistema, essa função deve ser chamada e os campos devem ser listados para o usuario saber o que deve informar, sempre confirmar os dados antes de registrar.`,
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        nome: {
          type: SchemaType.STRING,
          description: "Nome do produto",
        },
        estoque: {
          type: SchemaType.NUMBER,
          description: "Estoque atual do produto",
        },
        minimo: {
          type: SchemaType.NUMBER,
          description: "Estoque minimo do produto",
        },
        preco: {
          type: SchemaType.NUMBER,
          description: "Preco do produto",
        },
      },
      required: ["nome", "preco"],
    },
  },
];
