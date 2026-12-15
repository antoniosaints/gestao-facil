/** Opt-in HTTP authorization QA. Start qa:core-ia:ui first; owns only its synthetic tenant. */
import assert from "node:assert/strict";
import { prisma } from "../app/utils/prisma";
import { coreIaChoices } from "../app/external/gemini/callGemini";
import { JwtUtil } from "../app/utils/jwt";
import { Prisma } from "../generated";
import type { CustomData } from "../app/helpers/getCustomRequest";

async function main() {
  assert.equal(
    process.env.CORE_IA_QA_ACCESS,
    "1",
    "Opt-in: CORE_IA_QA_ACCESS=1 node --import tsx scripts/validateCoreIaAccess.ts",
  );
  const base = "http://127.0.0.1:4174";
  const apiBase = process.env.CORE_IA_QA_ACCESS_API_URL || base;
  assert.ok(
    [base, "http://127.0.0.1:3000"].includes(apiBase),
    "QA requests are restricted to the local QA or development API",
  );
  const context = (await (await fetch(`${base}/qa/context`)).json()) as any;
  const contaId = Number(context.user.contaId),
    userId = Number(context.user.id);
  const owner = await prisma.contas.findUniqueOrThrow({
    where: { id: contaId },
  });
  const user = await prisma.usuarios.findFirstOrThrow({
    where: { id: userId, contaId },
  });
  assert.ok(
    owner.nome.startsWith("core-ia-ui-qa-") &&
      owner.nome === owner.asaasCustomerId &&
      owner.email.endsWith("@example.invalid"),
  );
  assert.equal(owner.status, "ATIVO");
  assert.ok(user.senha.startsWith("!DISABLED-UI-QA"));
  const core = await prisma.moduloOnConta.findFirstOrThrow({
    where: { contaId, Modulos: { codigo: "core-ia" } },
  });
  assert.equal(
    await prisma.clientesFornecedores.count({ where: { contaId } }),
    0,
  );
  const request = {
    userId,
    contaId,
    email: user.email,
    permissao: "admin",
    contaStatus: "ATIVO",
  } as CustomData;
  const checks: string[] = [];
  async function post(body: object, token = context.token) {
    const result = await fetch(`${apiBase}/api/gemini/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
    return { status: result.status, body: (await result.json()) as any };
  }
  async function denied(body: object, label: string, token?: string) {
    const result = await post(body, token);
    assert.equal(result.status, 403, label);
    checks.push(label);
  }
  const role = (permissao: "admin" | "usuario" | "gerente" | "vendedor") =>
    prisma.usuarios.update({
      where: { id: userId, contaId },
      data: { permissao },
    });
  const menus = (keys: string[]) =>
    prisma.parametrosConta.update({
      where: { contaId },
      data: { menusVisiveis: keys },
    });
  // Prisma.DbNull is used explicitly below when restoring legacy all-visible settings.
  const resetMenus = () =>
    prisma.parametrosConta.update({
      where: { contaId },
      data: { menusVisiveis: Prisma.DbNull },
    });
  try {
    await role("admin");
    await resetMenus();
    const prepared = await post({
      prompt:
        "Cadastre o cliente Segurança IA QA, apenas o nome. Prepare a revisão.",
    });
    assert.equal(
      prepared.status,
      200,
      "authorized administrator can prepare review",
    );
    const preview = prepared.body.data.pendingActions?.[0];
    assert.ok(preview?.id, "The real provider must prepare a real review");
    assert.equal(
      await prisma.clientesFornecedores.count({ where: { contaId } }),
      0,
    );
    checks.push("authorized review does not write");
    const confirmation = {
      confirmation: { id: preview.id, decision: "confirm" },
    };

    await role("usuario");
    await denied(
      { prompt: "Cadastre cliente Não Permitido QA" },
      "stale admin JWT cannot create customer after demotion",
    );
    await denied(
      { prompt: "Registre uma receita de 20 reais na Caixa QA" },
      "ordinary user cannot create financial entry",
    );
    await denied(
      confirmation,
      "already-prepared review cannot execute after demotion",
    );
    await role("gerente");
    await denied(
      { prompt: "Cadastre produto chamado Não Permitido QA por R$ 10,00" },
      "manager cannot bypass product admin permission",
    );

    await role("admin");
    await menus(["core-ia", "financeiro"]);
    await denied(
      { prompt: "Cadastre cliente Não Permitido QA" },
      "hidden customer menu blocks preparation",
    );
    await denied(confirmation, "hidden menu blocks existing confirmation");
    await menus([
      "core-ia",
      "clientes",
      "financeiro",
      "financeiro:lancamentos",
    ]);
    await denied(
      { prompt: "Registre receita de 20 reais na Caixa QA" },
      "hidden finance submenu blocks writes",
    );
    await resetMenus();
    await denied(
      { prompt: "Cadastre serviço chamado Não Permitido QA por R$ 20,00" },
      "uninstalled services app blocks writes",
    );
    await denied(
      { prompt: "Liste os serviços do catálogo" },
      "uninstalled services app blocks reads",
    );

    const choice = await coreIaChoices.create(
      {
        kind: "produto",
        query: "QA",
        action: {
          name: "createReposicaoEstoqueProduto",
          field: "produto",
          args: { quantidade: 2 },
        },
      },
      request,
      {
        prompt: "Reponha 2 produtos QA",
        history: [],
        readOnly: false,
        writeTool: "createReposicaoEstoqueProduto",
      },
    );
    await menus(["core-ia", "clientes"]);
    await denied(
      { lookup: { choiceId: choice.id, search: "QA", page: 1 } },
      "existing SelectAjax cannot read hidden products",
    );
    await denied(
      {
        selection: {
          choiceId: choice.id,
          decision: "select",
          recordId: 999999,
        },
      },
      "existing selection cannot bypass hidden products with an id",
    );

    await menus(["clientes"]);
    await denied({ prompt: "Oi" }, "hidden Core IA blocks chat");
    await resetMenus();
    await prisma.moduloOnConta.deleteMany({
      where: { contaId, moduloId: core.moduloId },
    });
    await denied(confirmation, "uninstalled Core IA blocks confirmation");
    await prisma.moduloOnConta.create({
      data: {
        contaId,
        moduloId: core.moduloId,
        status: "ATIVO",
        valorAdicional: 0,
        vencimento: new Date(Date.now() + 86400000),
      },
    });

    // Existing product selection is part of an authorized sale, not product management.
    const productBase = await prisma.produtoBase.create({
      data: { contaId, nome: "Produto Permissões QA" },
    });
    const product = await prisma.produto.create({
      data: {
        contaId,
        produtoBaseId: productBase.id,
        nome: "Produto Permissões QA",
        preco: 10,
        estoque: 5,
        minimo: 0,
        ehPadrao: true,
      },
    });
    await role("vendedor");
    const sale = await post({
      prompt:
        "Registre venda de 1 unidade do produto Produto Permissões QA, sem cliente, sem desconto, pagamento OUTRO. Use o preço do catálogo e prepare a revisão.",
    });
    assert.equal(
      sale.status,
      200,
      "authorized salesperson can prepare a product sale",
    );
    const salePreview = sale.body.data.pendingActions?.[0];
    assert.ok(salePreview?.id, `Expected sale review: ${sale.body.data.reply}`);
    assert.equal(await prisma.vendas.count({ where: { contaId } }), 0);
    await denied(
      { prompt: "Cadastre produto chamado Não Permitido QA por R$ 10,00" },
      "salesperson still cannot create products",
    );
    const saleDone = await post({
      confirmation: { id: salePreview.id, decision: "confirm" },
    });
    assert.equal(saleDone.status, 200);
    assert.equal(saleDone.body.data.outcome, "done");
    assert.equal(await prisma.vendas.count({ where: { contaId } }), 1);
    assert.equal(
      Number(
        (await prisma.produto.findUniqueOrThrow({ where: { id: product.id } }))
          .estoque,
      ),
      4,
    );
    checks.push(
      "authorized salesperson can confirm product sale and stock changes once",
    );
    await role("admin");

    const other = await prisma.usuarios.create({
      data: {
        contaId,
        nome: "Outro operador QA",
        email: `${owner.nome}-other@example.invalid`,
        senha: "!DISABLED-UI-QA-NO-LOGIN",
        status: "ATIVO",
        permissao: "admin",
        pushReceiver: false,
        emailReceiver: false,
      },
    });
    const otherToken = JwtUtil.encode(
      { id: other.id, contaId, email: other.email, permissao: "admin", tv: 0 },
      3600,
    );
    assert.equal((await post(confirmation, otherToken)).status, 410);
    checks.push("another user cannot confirm the review");
    assert.equal(
      await prisma.clientesFornecedores.count({ where: { contaId } }),
      0,
    );
    const allowed = await post(confirmation);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.data.outcome, "done");
    await post(confirmation);
    assert.equal(
      await prisma.clientesFornecedores.count({ where: { contaId } }),
      1,
    );
    assert.equal(
      await prisma.lancamentoFinanceiro.count({ where: { contaId } }),
      0,
    );
    assert.equal(await prisma.vendas.count({ where: { contaId } }), 1);
    checks.push(
      "restored authorized customer confirmation writes once; no financial entries",
    );
    console.log(JSON.stringify({ passed: true, checks }, null, 2));
  } finally {
    await role("admin");
    await resetMenus();
    await prisma.$disconnect();
  }
}
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(
      JSON.stringify({
        passed: false,
        name: error?.name,
        message: error?.message,
      }),
    );
    process.exit(1);
  });
