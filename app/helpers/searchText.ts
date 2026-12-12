/** Comparação de busca sem distinguir maiúsculas, acentos ou composição Unicode.
 * Somente para pesquisa: nunca altera rótulos, nomes gravados, IDs ou permissões. */
export function normalizeSearchText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
}

export function includesSearchText(value: unknown, search: unknown): boolean {
  return normalizeSearchText(value).includes(normalizeSearchText(search));
}
