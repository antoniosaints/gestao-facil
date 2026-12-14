import { coreIaProductSearchTerms } from "./coreIaProductSearch";
import type {
  CoreIaChoiceKind,
  CoreIaChoiceSpec,
  CoreIaSelectedRecord,
} from "./coreIaChoiceSpec";
import { validateWrite, type WriteToolName } from "./coreIaToolPolicy";
function candidates(
  kind: CoreIaChoiceKind,
  query: string | undefined,
  selected: CoreIaSelectedRecord[],
) {
  const terms = coreIaProductSearchTerms(query ?? "");
  return selected.filter(
    (r) =>
      r.kind === kind &&
      terms.every((t) =>
        coreIaProductSearchTerms(
          [r.nome, r.nomeVariante, r.codigo].filter(Boolean).join(" "),
        ).some((v) => v.includes(t)),
      ),
  );
}
export function coreIaAlreadySelected(
  spec: CoreIaChoiceSpec,
  selected: CoreIaSelectedRecord[],
) {
  return candidates(spec.kind, spec.query, selected).length === 1;
}
// IDs escolhidos na interface prevalecem sobre nomes ambíguos/IDs inferidos pelo modelo.
// O prepare seguinte ainda consulta o registro na conta e valida estoque e permissões.
export function bindCoreIaSelectedRecords(
  name: WriteToolName,
  raw: unknown,
  selected: CoreIaSelectedRecord[],
) {
  const args = validateWrite(name, raw);
  if (name === "createVendaNova") {
    const clients = candidates("cliente", args.cliente, selected);
    if (clients.length === 1) {
      args.clienteId = clients[0].id;
      delete args.cliente;
    }
    args.itens = args.itens.map((item: any) => {
      const matches = candidates(
        item.tipo === "PRODUTO" ? "produto" : "servico",
        item.nome,
        selected,
      );
      return matches.length === 1 ? { ...item, id: matches[0].id } : item;
    });
  }
  if (name === "createLancamentoFinanceiro") {
    const accounts = candidates("conta", args.contaFinanceira, selected);
    if (accounts.length === 1) {
      args.contaFinanceiraId = accounts[0].id;
      args.contaFinanceira = accounts[0].nome;
    }
  }
  if (name === "createReposicaoEstoqueProduto") {
    const products = candidates("produto", args.produto, selected);
    if (products.length === 1) {
      args.idProduto = products[0].id;
      delete args.produto;
    }
  }
  return args;
}
