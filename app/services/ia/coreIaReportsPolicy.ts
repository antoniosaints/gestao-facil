import type { CoreIaReportAttachment } from "./coreIaReportPdf";
export const CORE_IA_PDF_TOOLS = new Set([
  "gerarRelatorioProdutosPdf",
  "gerarRelatorioVendasPdf",
  "gerarRelatorioFinanceiroPdf",
]);
export function coreIaReportAttachment(value: any): CoreIaReportAttachment {
  if (
    !value ||
    value.mimeType !== "application/pdf" ||
    typeof value.data !== "string" ||
    value.data.length > 2800000 ||
    !/^[0-9a-f-]{36}$/i.test(value.id ?? "") ||
    !/^[a-z0-9._-]+\.pdf$/i.test(value.name ?? "")
  )
    throw new Error("O relatório não retornou um arquivo PDF válido.");
  const buffer = Buffer.from(value.data, "base64");
  if (
    buffer.length !== value.size ||
    buffer.length > 2 * 1024 * 1024 ||
    !buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))
  )
    throw new Error("O relatório não retornou um arquivo PDF válido.");
  return {
    id: value.id,
    title: String(value.title).slice(0, 180),
    name: value.name,
    mimeType: "application/pdf",
    size: buffer.length,
    data: value.data,
  };
}
