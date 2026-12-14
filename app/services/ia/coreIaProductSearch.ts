import type { Prisma } from "../../../generated";
import { normalizeSearchText } from "../../helpers/searchText";

const CONNECTORS = new Set(["de", "da", "do", "das", "dos", "e", "com", "para"]);
const UNITS = new Set(["gb", "tb", "mb", "mhz", "ghz", "g", "kg", "ml", "l", "mm", "cm", "m", "w", "v", "un"]);
const CANDIDATE_LIMIT = 200;
const select = {
  id: true, Uid: true, nome: true, nomeVariante: true, codigo: true,
  estoque: true, minimo: true, preco: true, saidas: true, status: true,
  ProdutoBase: { select: { nome: true, Uid: true } },
} satisfies Prisma.ProdutoSelect;
type Product = Prisma.ProdutoGetPayload<{ select: typeof select }>;

/** Normaliza só a pesquisa: mantém nomes, códigos e unidades cadastrados intactos. */
export function coreIaProductSearchTerms(value: string): string[] {
  const terms = normalizeSearchText(value).match(/[\p{L}]+|\d+(?:[.,]\d+)*/gu) ?? [];
  return [...new Set(terms.map(term => term.replace(",", ".")).filter(term => !CONNECTORS.has(term)))];
}

function fields(product: Product) {
  return [product.nome, product.nomeVariante, product.codigo, product.Uid, product.ProdutoBase?.nome, product.ProdutoBase?.Uid].filter((value): value is string => Boolean(value));
}

function matches(product: Product, terms: string[]) {
  const fieldTokens = fields(product).map(coreIaProductSearchTerms);
  const tokens = fieldTokens.flat();
  if (!terms.every(term => tokens.some(token => /^\d/.test(term) || UNITS.has(term)
    ? token === term
    : token.includes(term)))) return false;
  // "240 GB" precisa existir junto em um campo, não em "SKU-240" + "SSD 480 GB".
  return terms.every((term, index) => {
    if (!/^\d/.test(term)) return true;
    const unit = [terms[index + 1], terms[index - 1]].find(value => UNITS.has(value));
    return !unit || fieldTokens.some(values => values.some((value, position) => value === term && values[position + 1] === unit));
  });
}

function relevance(product: Product, query: string, terms: string[]) {
  const raw = normalizeSearchText(query);
  if ([product.codigo, product.Uid, product.ProdutoBase?.Uid].some(value => value && normalizeSearchText(value) === raw)) return 0;
  if (fields(product).some(value => coreIaProductSearchTerms(value).join(" ") === terms.join(" "))) return 1;
  return 2;
}

/** Consultas limitadas e sempre no tenant; uma busca truncada nunca afirma ausência. */
export async function searchCoreIaProducts(db: any, contaId: number, search = "", limit = 20) {
  const query = search.trim();
  const terms = coreIaProductSearchTerms(query);
  const take = Math.min(Math.max(Math.trunc(limit), 1), CANDIDATE_LIMIT);
  if (query && (query.length > 180 || !terms.length || terms.length > 16)) return { produtos: [] as Product[], buscaIncompleta: true };
  if (!query) {
    const rows: Product[] = await db.produto.findMany({ where: { contaId }, select, orderBy: [{ nome: "asc" }, { id: "asc" }], take: take + 1 });
    return { produtos: rows.slice(0, take), buscaIncompleta: rows.length > take };
  }
  const exact: Product[] = await db.produto.findMany({
    where: { contaId, OR: [{ nome: query }, { codigo: query }, { Uid: query }, { ProdutoBase: { nome: query } }, { ProdutoBase: { Uid: query } }] },
    select, orderBy: [{ nome: "asc" }, { id: "asc" }], take: take + 1,
  });
  if (exact.length) return { produtos: exact.slice(0, take), buscaIncompleta: exact.length > take };
  const where: Prisma.ProdutoWhereInput = {
    contaId,
    AND: terms.map(term => ({ OR: [...new Set([term, term.replace(/\./g, ",")])].flatMap(value => [
      { nome: { contains: value } }, { nomeVariante: { contains: value } },
      { codigo: { contains: value } }, { Uid: { contains: value } },
      { ProdutoBase: { nome: { contains: value } } }, { ProdutoBase: { Uid: { contains: value } } },
    ]) })),
  };
  const rows: Product[] = await db.produto.findMany({ where, select, orderBy: [{ nome: "asc" }, { id: "asc" }], take: CANDIDATE_LIMIT + 1 });
  const found = rows.slice(0, CANDIDATE_LIMIT).filter(row => matches(row, terms)).sort((a, b) =>
    relevance(a, query, terms) - relevance(b, query, terms) || a.nome.localeCompare(b.nome, "pt-BR", { numeric: true }) || a.id - b.id,
  );
  return { produtos: found.slice(0, take), buscaIncompleta: rows.length > CANDIDATE_LIMIT || found.length > take };
}
