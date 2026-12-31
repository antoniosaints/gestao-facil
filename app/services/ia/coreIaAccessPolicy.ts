import { financialFieldPermissions } from '../permissions/businessFields';
import type { CustomData } from "../../helpers/getCustomRequest";
import { requiredToolPermission } from "./coreIaToolPolicy";
import { createHash } from "node:crypto";
import { toolPermissionsAllow } from '../permissions/toolPolicy';

export type CoreIaAccessState = {
  user: {
    id: number;
    contaId: number;
    status: string;
    permissao: string;
    superAdmin: boolean;
    permissions?: string[];
    customProfile?: boolean;
  };
  accountStatus: string;
  menus: unknown;
  modules: {
    code: string;
    enabled: boolean;
    status: string;
    expiresAt: Date | string;
  }[];
};
type Rule = { menus: string[]; apps?: string[]; level?: number };
export const CORE_IA_ACCESS_RULES: Record<string, Rule> = {
  buscarAjudaSistema: { menus: [] },
  getCapacidadesCoreIa: { menus: [] },
  buscarClientePorNomeParaOperacao: { menus: ["clientes"] },
  getClientesSistema: { menus: ["clientes"] },
  createClienteNovo: { menus: ["clientes"] },
  getProdutosSistema: { menus: ["produtos:lista"] },
  createProdutoNovo: { menus: ["produtos:lista"] },
  getProdutoReposicao: { menus: ["produtos:reposicao"] },
  createReposicaoEstoqueProduto: { menus: ["produtos:reposicao"] },
  getMovimentacoesEstoque: { menus: ["produtos:movimentacoes"] },
  gerarRelatorioProdutosPdf: { menus: ["produtos:lista"] },
  getServicosSistema: { menus: ["servicos:lista"], apps: ["servicos"] },
  createServicoNovo: { menus: ["servicos:lista"], apps: ["servicos"] },
  getOrdensPorStatus: { menus: ["servicos:os"], apps: ["servicos"] },
  getResumoOrdensServicos: { menus: ["servicos:painel"], apps: ["servicos"] },
  createVendaNova: { menus: ["vendas:lista"] },
  getResumoVendas: { menus: ["vendas:painel"] },
  gerarRelatorioVendasPdf: { menus: ["vendas:lista"] },
  createLancamentoFinanceiro: { menus: ["financeiro:lancamentos"] },
  getResumoFinanceiro: { menus: ["financeiro:painel"] },
  getLancamentosPorPeriodo: { menus: ["financeiro:lancamentos"] },
  consultarPendenciasFinanceiras: { menus: ["financeiro:acompanhamento"] },
  getDemonstrativoFinanceiro: { menus: ["financeiro:demonstrativo"] },
  gerarRelatorioFinanceiroPdf: { menus: ["financeiro:lancamentos"] },
  selecionarContaFinanceira: { menus: ["financeiro:contas"], level: 3 },
  selecionarProdutoVenda: {
    menus: ["vendas:lista", "produtos:lista"],
    level: 2,
  },
  getPanoramaNegocio: {
    menus: [
      "dashboard",
      "vendas:painel",
      "financeiro:painel",
      "financeiro:lancamentos",
      "produtos:painel",
      "produtos:lista",
      "clientes",
    ],
  },
};
const levels: Record<string, number> = {
  root: 5,
  admin: 4,
  gerente: 3,
  tecnico: 2,
  vendedor: 2,
  usuario: 1,
};
function visible(menu: string, settings: unknown) {
  if (settings === null || settings === undefined) return true;
  if (
    !Array.isArray(settings) ||
    settings.some((key) => typeof key !== "string")
  )
    return false;
  const parent = menu.split(":")[0];
  return (
    settings.includes(parent) &&
    (!menu.includes(":") || !settings.includes(menu))
  );
}
export function coreIaChatAllowed(
  state: CoreIaAccessState | null,
  request: CustomData,
  now = Date.now(),
) {
  if (
    !state ||
    state.user.id !== request.userId ||
    state.user.contaId !== request.contaId ||
    state.user.status !== "ATIVO" ||
    state.accountStatus !== "ATIVO" ||
    (!state.user.superAdmin && !levels[state.user.permissao]) ||
    !visible("core-ia", state.menus)
  )
    return false;
  if (state.user.permissions && !state.user.permissions.includes('core_ia:conversar')) return false;
  return moduleActive(state, "core-ia", now);
}
function moduleActive(state: CoreIaAccessState, code: string, now: number) {
  return state.modules.some(
    (app) =>
      app.code === code &&
      app.enabled &&
      (app.status === "ATIVO" ||
        (app.status === "CANCELAMENTO_AGENDADO" &&
          (app.expiresAt instanceof Date
            ? app.expiresAt.getTime()
            : Date.parse(app.expiresAt)) > now)),
  );
}
export function coreIaToolAllowed(
  state: CoreIaAccessState | null,
  request: CustomData,
  name: string,
  args?: any,
  now = Date.now(),
): boolean {
  if (!coreIaChatAllowed(state, request, now)) return false;
  if (name === 'createLancamentoFinanceiro' && state!.user.permissions && financialFieldPermissions(args).some(key => !state!.user.permissions!.includes(key))) return false;
  if (state!.user.permissions && !toolPermissionsAllow(state!.user.permissions, name)) return false;
  const rule = Object.prototype.hasOwnProperty.call(CORE_IA_ACCESS_RULES, name)
    ? CORE_IA_ACCESS_RULES[name]
    : undefined;
  if (
    !rule ||
    (!state!.user.customProfile && (state!.user.superAdmin ? 100 : (levels[state!.user.permissao] ?? 0)) <
      (rule.level ?? requiredToolPermission(name)))
  )
    return false;
  const menus =
    name === "gerarRelatorioFinanceiroPdf" && args?.visao === "DRE"
      ? ["financeiro:demonstrativo"]
      : rule.menus;
  if (
    !menus.every((menu) => visible(menu, state!.menus)) ||
    !(rule.apps ?? []).every((app) => moduleActive(state!, app, now))
  )
    return false;
  if (
    name === "gerarRelatorioProdutosPdf" &&
    args?.visao === "VENDIDOS" &&
    !coreIaToolAllowed(state, request, "getResumoVendas", undefined, now)
  )
    return false;
  if (
    name === "createLancamentoFinanceiro" &&
    (args?.contaFinanceira || args?.contaFinanceiraId) &&
    !coreIaToolAllowed(
      state,
      request,
      "selecionarContaFinanceira",
      undefined,
      now,
    )
  )
    return false;
  if (name === "createVendaNova") {
    if (
      (args?.cliente || args?.clienteId) &&
      !coreIaToolAllowed(state, request, "getClientesSistema", undefined, now)
    )
      return false;
    if (Array.isArray(args?.itens))
      for (const item of args.itens) {
        if (
          item.tipo === "PRODUTO" &&
          !coreIaToolAllowed(
            state,
            request,
            "selecionarProdutoVenda",
            undefined,
            now,
          )
        )
          return false;
        if (
          item.tipo === "SERVICO" &&
          !coreIaToolAllowed(
            state,
            request,
            "getServicosSistema",
            undefined,
            now,
          )
        )
          return false;
      }
  }
  return true;
}
export class CoreIaAccessDenied extends Error {
  status = 403;
  code = "core_ia_access_denied";
  constructor(detail?: string) {
    super(
      detail
        ? `Esta operação não está disponível para seu usuário: ${detail}. Verifique as permissões, os menus visíveis e os apps ativos com o administrador.`
        : "Esta operação não está disponível para seu usuário. Verifique as permissões, os menus visíveis e os apps ativos com o administrador.",
    );
  }
}
export function coreIaDeniedDetail(
  state: CoreIaAccessState | null,
  request: CustomData,
  name: string,
): string | undefined {
  if (!state) return "usuário não encontrado na conta";
  if (!coreIaChatAllowed(state, request))
    return "o Core IA não está ativo ou visível para esta conta";
  const rule = CORE_IA_ACCESS_RULES[name];
  if (!rule) return "operação não reconhecida";
  const level = state.user.superAdmin ? 100 : (levels[state.user.permissao] ?? 0);
  if (level < (rule.level ?? requiredToolPermission(name)))
    return `requer permissão maior que ${state.user.permissao}`;
  const hidden = rule.menus.filter((menu) => !visible(menu, state.menus));
  if (hidden.length)
    return `menu ${hidden.map((menu) => menu.split(":")[0]).join(", ")} não está visível na conta`;
  const inactive = (rule.apps ?? []).filter((app) => !moduleActive(state, app, Date.now()));
  if (inactive.length) return `app ${inactive.join(", ")} não está ativo na conta`;
  return undefined;
}
export function createCoreIaAccess(
  load: (request: CustomData) => Promise<CoreIaAccessState | null>,
) {
  return {
    async chat(request: CustomData) {
      return coreIaChatAllowed(await load(request), request);
    },
    async fingerprint(request: CustomData) {
      const state = await load(request);
      if (!coreIaChatAllowed(state, request)) throw new CoreIaAccessDenied();
      return createHash("sha256")
        .update(
          JSON.stringify({
            user: state!.user,
            accountStatus: state!.accountStatus,
            menus: Array.isArray(state!.menus)
              ? [...state!.menus].sort()
              : state!.menus,
            modules: [...state!.modules].sort((a, b) =>
              a.code.localeCompare(b.code),
            ),
          }),
        )
        .digest("hex");
    },
    async allowed(request: CustomData, names: string[]) {
      const state = await load(request);
      return new Set(
        names.filter((name) => coreIaToolAllowed(state, request, name)),
      );
    },
    async assert(request: CustomData, name: string, args?: any) {
      const state = await load(request);
      if (!coreIaToolAllowed(state, request, name, args)) {
        console.warn("[core-ia] acesso negado", {
          tool: name,
          userId: request.userId,
          contaId: request.contaId,
          permissao: state?.user.permissao,
          menus: state?.menus,
        });
        throw new CoreIaAccessDenied(coreIaDeniedDetail(state, request, name));
      }
    },
  };
}
