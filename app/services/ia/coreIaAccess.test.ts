import test from "node:test";
import assert from "node:assert/strict";
import type { CustomData } from "../../helpers/getCustomRequest";
import { CORE_IA_CAPABILITIES } from "./coreIaCapabilities";
import { requiredToolPermission } from "./coreIaToolPolicy";
import {
  CORE_IA_ACCESS_RULES,
  coreIaChatAllowed,
  coreIaToolAllowed,
  createCoreIaAccess,
  type CoreIaAccessState,
} from "./coreIaAccessPolicy";
import { CoreIaActions, type StoredAction } from "./coreIaActions";
import { runCoreIaAgent } from "./coreIaAgent";
import { resolveCoreIaContext } from "./coreIaIntent";

const request = { userId: 42, contaId: 7, permissao: "root" } as CustomData;
const state = (): CoreIaAccessState => ({
  user: {
    id: 42,
    contaId: 7,
    status: "ATIVO",
    permissao: "admin",
    superAdmin: false,
  },
  accountStatus: "ATIVO",
  menus: null,
  modules: ["core-ia", "servicos"].map((code) => ({
    code,
    enabled: true,
    status: "ATIVO",
    expiresAt: "2099-01-01",
  })),
});
test("all registered capabilities have explicit access rules and unknown tools fail closed", () => {
  for (const capability of CORE_IA_CAPABILITIES) {
    assert.ok(CORE_IA_ACCESS_RULES[capability.name], capability.name);
    assert.ok(
      Number.isFinite(requiredToolPermission(capability.name)),
      capability.name,
    );
    assert.equal(
      coreIaToolAllowed(state(), request, capability.name),
      true,
      capability.name,
    );
  }
  assert.equal(requiredToolPermission("newUnreviewedTool"), Infinity);
  assert.equal(coreIaToolAllowed(state(), request, "newUnreviewedTool"), false);
});
test("permissions use the current database role, never the stale root claim in the request", () => {
  const matrix: Record<string, Record<string, boolean>> = {
    usuario: {
      createClienteNovo: false,
      getClientesSistema: true,
      createVendaNova: false,
      createLancamentoFinanceiro: false,
      getProdutosSistema: false,
    },
    vendedor: {
      createClienteNovo: true,
      createVendaNova: true,
      createLancamentoFinanceiro: false,
      getProdutosSistema: false,
      getResumoVendas: false,
    },
    tecnico: {
      createServicoNovo: true,
      getServicosSistema: true,
      createLancamentoFinanceiro: false,
      getProdutosSistema: false,
    },
    gerente: {
      createLancamentoFinanceiro: true,
      getResumoVendas: true,
      createProdutoNovo: false,
      getProdutosSistema: false,
      getPanoramaNegocio: false,
    },
    admin: {
      createLancamentoFinanceiro: true,
      createProdutoNovo: true,
      createReposicaoEstoqueProduto: true,
    },
    root: { createLancamentoFinanceiro: true, createProdutoNovo: true },
  };
  for (const [role, tools] of Object.entries(matrix))
    for (const [tool, expected] of Object.entries(tools)) {
      const current = state();
      current.user.permissao = role;
      assert.equal(
        coreIaToolAllowed(current, request, tool),
        expected,
        `${role}: ${tool}`,
      );
    }
});
test("inactive/deleted users, another account, blocked accounts and hidden Core IA cannot access chat", () => {
  assert.equal(coreIaChatAllowed(null, request), false);
  for (const change of [
    (s: CoreIaAccessState) => {
      s.user.status = "INATIVO";
    },
    (s: CoreIaAccessState) => {
      s.user.id = 99;
    },
    (s: CoreIaAccessState) => {
      s.user.contaId = 99;
    },
    (s: CoreIaAccessState) => {
      s.accountStatus = "BLOQUEADO";
    },
    (s: CoreIaAccessState) => {
      s.menus = ["financeiro"];
    },
    (s: CoreIaAccessState) => {
      s.modules = [];
    },
    (s: CoreIaAccessState) => {
      s.modules[0].enabled = false;
    },
    (s: CoreIaAccessState) => {
      s.modules[0].status = "CANCELADO";
    },
  ]) {
    const current = state();
    change(current);
    assert.equal(coreIaChatAllowed(current, request), false);
  }
});
test("every protected submenu and parent is enforced for administrators and superadmins", () => {
  for (const [tool, rule] of Object.entries(CORE_IA_ACCESS_RULES))
    for (const menu of rule.menus) {
      for (const superAdmin of [false, true]) {
        const current = state();
        current.user.superAdmin = superAdmin;
        const parents = [
          ...new Set([
            "core-ia",
            ...rule.menus.map((key) => key.split(":")[0]),
          ]),
        ];
        current.menus = menu.includes(":")
          ? [...parents, menu]
          : parents.filter((key) => key !== menu);
        assert.equal(
          coreIaToolAllowed(current, request, tool),
          false,
          `${tool}: ${menu}`,
        );
      }
    }
  const malformed = state();
  malformed.menus = { financeiro: true };
  assert.equal(coreIaChatAllowed(malformed, request), false);
});
test("service app lifecycle blocks catalog, OS and service-sale dependencies", () => {
  assert.equal(
    resolveCoreIaContext("Liste os serviços do catálogo").entity,
    "serviço",
  );
  for (const status of [
    "CANCELADO",
    "PENDENTE_ATIVACAO",
    "UNINSTALLED",
    "DISABLED",
    "EXPIRED",
  ]) {
    const current = state();
    if (status === "UNINSTALLED")
      current.modules = current.modules.filter(
        (app) => app.code !== "servicos",
      );
    else {
      const app = current.modules[1];
      app.status =
        status === "DISABLED"
          ? "ATIVO"
          : status === "EXPIRED"
            ? "CANCELAMENTO_AGENDADO"
            : status;
      app.enabled = status !== "DISABLED";
      app.expiresAt = "2020-01-01";
    }
    for (const tool of [
      "getServicosSistema",
      "createServicoNovo",
      "getOrdensPorStatus",
      "getResumoOrdensServicos",
    ])
      assert.equal(
        coreIaToolAllowed(current, request, tool),
        false,
        `${status}: ${tool}`,
      );
    assert.equal(
      coreIaToolAllowed(current, request, "createVendaNova", {
        itens: [{ tipo: "SERVICO", id: 1 }],
      }),
      false,
    );
  }
  const scheduled = state();
  scheduled.modules[1].status = "CANCELAMENTO_AGENDADO";
  assert.equal(
    coreIaToolAllowed(scheduled, request, "createServicoNovo"),
    true,
  );
});
test("sales, reports and overview cannot expose hidden domains through another tool or supplied ids", () => {
  const current = state();
  current.menus = ["core-ia", "vendas", "financeiro", "clientes", "servicos"];
  assert.equal(
    coreIaToolAllowed(current, request, "createVendaNova", {
      itens: [{ tipo: "PRODUTO", id: 123 }],
    }),
    false,
  );
  assert.equal(
    coreIaToolAllowed(current, request, "getPanoramaNegocio"),
    false,
  );
  current.menus = ["core-ia", "financeiro", "financeiro:contas"];
  assert.equal(
    coreIaToolAllowed(current, request, "createLancamentoFinanceiro", {
      contaFinanceiraId: 123,
    }),
    false,
  );
  current.menus = ["core-ia", "financeiro", "financeiro:demonstrativo"];
  assert.equal(
    coreIaToolAllowed(current, request, "gerarRelatorioFinanceiroPdf", {
      visao: "DRE",
    }),
    false,
  );
  current.menus = ["core-ia", "produtos"];
  assert.equal(
    coreIaToolAllowed(current, request, "gerarRelatorioProdutosPdf", {
      visao: "VENDIDOS",
    }),
    false,
  );
});
test("a salesperson can select products for a sale without product-management permission", () => {
  const current = state();
  current.user.permissao = "vendedor";
  current.modules = current.modules.filter((app) => app.code !== "servicos");
  assert.equal(
    coreIaToolAllowed(current, request, "createVendaNova", {
      itens: [{ tipo: "PRODUTO", id: 123 }],
    }),
    true,
  );
  assert.equal(
    coreIaToolAllowed(current, request, "selecionarProdutoVenda"),
    true,
  );
  assert.equal(
    coreIaToolAllowed(current, request, "getProdutosSistema"),
    false,
  );
  assert.equal(coreIaToolAllowed(current, request, "createProdutoNovo"), false);
  assert.equal(
    coreIaToolAllowed(current, request, "createReposicaoEstoqueProduto"),
    false,
  );
  current.menus = ["core-ia", "vendas", "clientes"];
  assert.equal(
    coreIaToolAllowed(current, request, "createVendaNova", {
      itens: [{ tipo: "PRODUTO", id: 123 }],
    }),
    false,
  );
});
test("permissions/apps are rechecked before claiming a pending confirmation; denial does not execute", async () => {
  let current = state(),
    writes = 0;
  const access = createCoreIaAccess(async () => structuredClone(current));
  const values = new Map<string, StoredAction>();
  const store = {
    put: async (key: string, value: StoredAction) => {
      values.set(key, structuredClone(value));
    },
    get: async (key: string) => values.get(key) ?? null,
    claim: async (key: string) => {
      const value = values.get(key);
      if (value?.state !== "pending") return false;
      value.state = "executing";
      return true;
    },
  };
  const actions = new CoreIaActions(
    store,
    async () => {
      writes++;
      return { response: { id: 1 } };
    },
    (name, args, req) => access.assert(req, name, args),
  );
  for (const restrict of [
    () => {
      current.user.permissao = "usuario";
    },
    () => {
      current.menus = ["core-ia"];
    },
    () => {
      current.modules[0].status = "CANCELADO";
    },
  ]) {
    current = state();
    const preview = await actions.propose(
      {
        name: "createLancamentoFinanceiro",
        args: { valor: 20 },
        title: "Receita QA",
        fields: [],
      },
      request,
    );
    restrict();
    await assert.rejects(
      actions.decide(preview.id, "confirm", request),
      (error: any) => error.status === 403,
    );
    assert.equal([...values.values()].at(-1)!.state, "pending");
  }
  assert.equal(writes, 0);
  current = state();
  const preview = await actions.propose(
    {
      name: "createClienteNovo",
      args: { nome: "QA" },
      title: "Cliente",
      fields: [],
    },
    request,
  );
  await actions.decide(preview.id, "confirm", request);
  await actions.decide(preview.id, "confirm", request);
  assert.equal(writes, 1);
});
test("a hidden financial domain is blocked before a model tool can read real data", async () => {
  const current = state();
  current.menus = ["core-ia", "clientes"];
  const access = createCoreIaAccess(async () => current);
  let rounds = 0,
    reads = 0;
  await runCoreIaAgent("Mostre meu financeiro", request, {
    knownTools: new Set(["getResumoFinanceiro"]),
    readOnly: true,
    chat: {
      getHistory: async () => [],
      sendMessage: async () => ({
        response: {
          functionCalls: () =>
            ++rounds === 1
              ? [{ name: "getResumoFinanceiro", args: {} }]
              : undefined,
          text: () => "Acesso indisponível.",
        },
      }),
    },
    actions: {} as CoreIaActions,
    authorize: async () => true,
    authorizeTool: (req, name, args) => access.assert(req, name, args),
    read: async () => {
      reads++;
      return {};
    },
    prepare: async () => assert.fail("read only"),
  });
  assert.equal(reads, 0);
});

test('perfis personalizados exigem ações exatas e a IA perde acesso após revogação', () => {
  const current=state();
  current.user.customProfile=true;
  current.user.permissions=['core_ia:conversar','core_ia:executar_acoes','financeiro:lancar_financeiro'];
  assert.equal(coreIaToolAllowed(current,request,'createLancamentoFinanceiro'),true);
  assert.equal(coreIaToolAllowed(current,request,'createVendaNova'),false);
  current.user.permissions=['core_ia:conversar','financeiro:lancar_financeiro'];
  assert.equal(coreIaToolAllowed(current,request,'createLancamentoFinanceiro'),false);
  current.user.permissions=[];
  assert.equal(coreIaChatAllowed(current,request),false);
});
