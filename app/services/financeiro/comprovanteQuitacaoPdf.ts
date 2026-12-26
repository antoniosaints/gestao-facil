import PDFDocument from "pdfkit";
import { format, formatFinancialDate } from "../../helpers/financialDate";
import type {
  ComprovanteFormato,
  ComprovanteQuitacao,
} from "./comprovanteQuitacaoService";

type Cell = {
  text: string;
  width?: number;
  size?: number;
  bold?: boolean;
  muted?: boolean;
  align?: "left" | "center" | "right";
};
type Block = {
  cells?: Cell[];
  gap?: number;
  padding?: number;
  line?: boolean;
  shade?: boolean;
  logo?: "center" | "right";
  total?: { label: string; value: string; note: string };
  keepNext?: number;
  tableRow?: boolean;
};
const mm = (value: number) => (value * 72) / 25.4;
const money = (value: number) =>
  value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const payment = (value: string) => value.replace(/_/g, " ");

export async function gerarComprovanteQuitacaoPdf(
  data: ComprovanteQuitacao,
  options: {
    formato: ComprovanteFormato;
    mensagem: string;
    logo?: string | Buffer;
    now?: Date;
  },
): Promise<Buffer> {
  const thermal = options.formato === "80mm";
  const margin = thermal ? 13 : 44;
  const width = thermal ? mm(80) : 595.28;
  const contentWidth = width - margin * 2;
  const size = thermal ? 8 : 10;
  const empresa = data.empresa;
  const ref = data.lancamento.Uid || `#${data.lancamento.id}`;
  const recebimento = data.lancamento.tipo === "RECEITA";
  const parcial = data.escopo === "lancamento" && data.emAberto > 0;
  const blocks: Block[] = [];
  const add = (text: string, extra: Partial<Cell> = {}, gap = 4) =>
    blocks.push({ cells: [{ text, ...extra }], gap });
  const center = thermal ? ("center" as const) : ("left" as const);
  if (options.logo && thermal) blocks.push({ logo: "center", gap: 5 });
  blocks.push({
    logo: options.logo && !thermal ? "right" : undefined,
    cells: [
      {
        text: empresa.nomeFantasia || empresa.nome,
        size: thermal ? 12 : 18,
        bold: true,
        align: center,
        width: thermal ? 1 : 0.83,
      },
    ],
    gap: 4,
  });
  const headerStart = blocks.length - 1;
  const companyStyle = {
    size: thermal ? 7.2 : 9,
    muted: true,
    align: center,
    width: thermal ? 1 : 0.83,
  };
  if (empresa.documento) add(`CPF/CNPJ ${empresa.documento}`, companyStyle, 2);
  if (empresa.endereco) add(empresa.endereco, companyStyle, 2);
  if (empresa.telefone) add(empresa.telefone, companyStyle, 2);
  if (empresa.email) add(empresa.email, companyStyle, 2);
  blocks[headerStart].keepNext = blocks.length - headerStart - 1;
  blocks.push({ line: true, gap: thermal ? 9 : 16 });
  add(
    "COMPROVANTE DE QUITAÇÃO",
    { size: thermal ? 10.5 : 17, bold: true, align: center },
    4,
  );
  add(
    `${recebimento ? "Recebimento" : "Pagamento"} ${data.escopo === "parcela" ? "da parcela" : "do lançamento"}`,
    { size: thermal ? 7.5 : 9, muted: true, align: center },
    thermal ? 9 : 14,
  );
  add(data.lancamento.descricao, { bold: true, size: thermal ? 10 : 12 }, 4);
  add(`Referência: ${ref}`, { size: thermal ? 7.2 : 9, muted: true }, 4);
  add(
    `Cliente/fornecedor: ${data.lancamento.cliente?.nome || "(sem cliente)"}`,
    { size: thermal ? 7.5 : 9 },
    3,
  );
  if (data.lancamento.cliente?.documento)
    add(
      `CPF/CNPJ ${data.lancamento.cliente.documento}`,
      { size: thermal ? 7.2 : 9, muted: true },
      3,
    );
  const count = `${data.parcelas.length} ${data.parcelas.length === 1 ? "parcela quitada" : "parcelas quitadas"}`;
  const pending = `${data.emAberto} ${data.emAberto === 1 ? "parcela em aberto" : "parcelas em aberto"}`;
  blocks.push({
    total: {
      label: `TOTAL ${recebimento ? "RECEBIDO" : "PAGO"}`,
      value: money(data.total),
      note: parcial
        ? `Quitação parcial - ${pending}`
        : data.escopo === "parcela"
          ? "Quitação desta parcela"
          : count,
    },
    gap: thermal ? 10 : 18,
  });
  add(
    data.escopo === "parcela"
      ? "DETALHE DO PAGAMENTO"
      : `PAGAMENTOS REALIZADOS (${data.parcelas.length})`,
    { size: thermal ? 7.5 : 9, bold: true, muted: true },
    6,
  );
  const tableCells = (values: string[], bold = false): Cell[] => {
    const widths = [0.28, 0.18, 0.18, 0.16, 0.2];
    return values.map((text, i) => ({
      text,
      width: widths[i],
      size: 9,
      bold: bold || i === 4,
      align: i === 4 ? "right" : "left",
    }));
  };
  const tableHeader: Block = {
    cells: tableCells(
      ["Parcela", "Vencimento", "Quitação", "Método", "Valor"],
      true,
    ),
    padding: 7,
    shade: true,
    gap: 0,
  };
  if (!thermal) blocks.push(tableHeader);
  for (const parcela of data.parcelas) {
    const label =
      parcela.numero === 0
        ? "Entrada"
        : !data.lancamento.recorrente && !data.lancamento.recorrencia
          ? "À vista"
          : `Parcela ${parcela.numero}`;
    const paidDate = parcela.dataPagamento
      ? formatFinancialDate(parcela.dataPagamento)
      : "Não informada";
    const dueDate = formatFinancialDate(parcela.vencimento);
    if (thermal) {
      const start = blocks.length;
      blocks.push({
        cells: [
          { text: label, width: 0.52, bold: true, size: 9 },
          {
            text: money(parcela.valor),
            width: 0.48,
            bold: true,
            size: 10,
            align: "right",
          },
        ],
        gap: 3,
      });
      if (parcela.descricao) add(parcela.descricao, { size: 7.5 }, 3);
      add(
        `Quitação: ${paidDate}  |  ${payment(parcela.formaPagamento)}`,
        { size: 7.2 },
        2,
      );
      add(`Vencimento: ${dueDate}`, { size: 7.2, muted: true }, 4);
      blocks.push({ line: true, gap: 6 });
      blocks[start].keepNext = blocks.length - start - 1;
    } else {
      blocks.push({
        cells: tableCells([
          parcela.descricao ? `${label}\n${parcela.descricao}` : label,
          dueDate,
          paidDate,
          payment(parcela.formaPagamento),
          money(parcela.valor),
        ]),
        padding: 7,
        line: true,
        tableRow: true,
        gap: 0,
      });
    }
  }
  if (!thermal) blocks.push({ gap: 14 });
  const outroStart = blocks.length;
  if (options.mensagem) {
    add("MENSAGEM", { size: thermal ? 7.5 : 9, bold: true, muted: true }, 4);
    add(options.mensagem, { size: thermal ? 8 : 10 }, 10);
  }
  add(
    "Comprovante referente às quitações acima.",
    { size: thermal ? 7 : 8, muted: true, align: center },
    5,
  );
  add(
    `Emitido em ${format(options.now ?? new Date(), "dd/MM/yyyy HH:mm:ss")} (Brasília)`,
    { size: thermal ? 6.5 : 8, muted: true, align: center },
    3,
  );
  add(
    "Documento não fiscal",
    { size: thermal ? 6.5 : 8, muted: true, align: center },
    0,
  );
  blocks[outroStart].keepNext = blocks.length - outroStart - 1;

  const doc = new PDFDocument({
    autoFirstPage: false,
    info: {
      Title: "Comprovante de quitação",
      Author: empresa.nomeFantasia || empresa.nome,
    },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const measure = new PDFDocument({ size: [width, mm(1000)], margin });
  measure.resume();
  const cellWidth = (cell: Cell, block: Block, index: number) =>
    (contentWidth - 2 * (block.padding ?? 0)) * (cell.width ?? 1) -
    (index < (block.cells?.length ?? 0) - 1 ? 8 : 0);
  const textHeight = (
    text: string,
    textSize: number,
    textWidth: number,
    bold = false,
  ) => {
    measure.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(textSize);
    return measure.heightOfString(text, { width: textWidth, lineGap: 1.5 });
  };
  const heightOf = (block: Block) => {
    if (block.total)
      return (
        62 + textHeight(block.total.note, thermal ? 7.5 : 9, contentWidth - 20)
      );
    const text = Math.max(
      0,
      ...(block.cells ?? []).map((cell, i) =>
        textHeight(
          cell.text,
          cell.size ?? size,
          cellWidth(cell, block, i),
          cell.bold,
        ),
      ),
    );
    return (
      Math.max(text, block.logo === "center" ? 30 : 0) +
      2 * (block.padding ?? 0) +
      (block.line ? 5 : 0)
    );
  };
  const heights = blocks.map(heightOf);
  const tableHeaderHeight = heightOf(tableHeader);
  measure.end();
  const requiredHeight =
    heights.reduce((sum, height, i) => sum + height + (blocks[i].gap ?? 0), 0) +
    margin * 2;
  const pageSize: [number, number] | "A4" = thermal
    ? [width, Math.min(mm(1000), Math.max(mm(100), requiredHeight + 3))]
    : "A4";
  doc.addPage({ size: pageSize, margin });
  let y = margin;
  const draw = (block: Block, height: number) => {
    const pad = block.padding ?? 0;
    if (block.shade) doc.rect(margin, y, contentWidth, height).fill("#F1F3F5");
    if (block.total) {
      const total = block.total;
      if (!thermal)
        doc
          .roundedRect(margin, y + 4, contentWidth, height - 4, 5)
          .fill("#F1F3F5");
      else
        doc
          .moveTo(margin, y + 4)
          .lineTo(width - margin, y + 4)
          .strokeColor("#CBD0D6")
          .lineWidth(0.5)
          .stroke();
      const align = thermal ? "center" : "left";
      const x = margin + 10;
      const w = contentWidth - 20;
      doc
        .fillColor("#4B5563")
        .font("Helvetica-Bold")
        .fontSize(thermal ? 7.5 : 9)
        .text(total.label, x, y + 13, { width: w, align });
      doc
        .fillColor("#111827")
        .font("Helvetica-Bold")
        .fontSize(thermal ? 22 : 27)
        .text(total.value, x, y + 27, { width: w, align });
      doc
        .font("Helvetica")
        .fontSize(thermal ? 7.5 : 9)
        .fillColor("#4B5563")
        .text(total.note, x, y + 58, { width: w, align, lineGap: 1.5 });
    }
    if (block.logo && options.logo) {
      try {
        doc.image(
          options.logo,
          block.logo === "center" ? (width - 38) / 2 : width - margin - 42,
          y,
          { fit: [block.logo === "center" ? 38 : 42, thermal ? 30 : 38] },
        );
      } catch {
        /* Cabeçalho textual permanece disponível sem a imagem. */
      }
    }
    let x = margin + pad;
    for (const [i, cell] of (block.cells ?? []).entries()) {
      doc
        .font(cell.bold ? "Helvetica-Bold" : "Helvetica")
        .fontSize(cell.size ?? size)
        .fillColor(cell.muted ? "#4B5563" : "#111827");
      doc.text(cell.text, x, y + pad, {
        width: cellWidth(cell, block, i),
        align: cell.align ?? "left",
        lineGap: 1.5,
      });
      x += (contentWidth - pad * 2) * (cell.width ?? 1);
    }
    if (block.line)
      doc
        .moveTo(margin, y + height - 1)
        .lineTo(width - margin, y + height - 1)
        .lineWidth(0.4)
        .strokeColor("#D1D5DB")
        .stroke();
    y += height + (block.gap ?? 0);
  };
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const groupHeight = block.keepNext
      ? heights
          .slice(i, i + block.keepNext + 1)
          .reduce(
            (sum, h, offset) => sum + h + (blocks[i + offset].gap ?? 0),
            0,
          )
      : heights[i];
    if (
      y > margin &&
      y + Math.min(groupHeight, doc.page.height - margin * 2) >
        doc.page.height - margin
    ) {
      const remainingHeight = heights
        .slice(i)
        .reduce(
          (sum, h, offset) => sum + h + (blocks[i + offset].gap ?? 0),
          margin * 2 + 3,
        );
      doc.addPage({
        size: thermal
          ? [width, Math.min(mm(1000), Math.max(mm(100), remainingHeight))]
          : "A4",
        margin,
      });
      y = margin;
      if (block.tableRow) draw(tableHeader, tableHeaderHeight);
    }
    const pageBefore = doc.page;
    draw(block, heights[i]);
    // Textos maiores que uma página podem continuar automaticamente pelo PDFKit.
    if (doc.page !== pageBefore) y = doc.y + (block.gap ?? 0);
  }
  doc.end();
  return result;
}
