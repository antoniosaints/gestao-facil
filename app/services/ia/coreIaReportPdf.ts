import PDFDocument from "pdfkit";
import { randomUUID } from "node:crypto";
import { format as financialFormat } from "../../helpers/financialDate";

export type CoreIaReportAttachment = {
  id: string;
  name: string;
  title: string;
  mimeType: "application/pdf";
  size: number;
  data: string;
};
export type CoreIaReportView = {
  title: string;
  subtitle: string;
  organization?: string;
  criteria: string[];
  metrics: { label: string; value: string }[];
  columns: { label: string; width: number; align?: "left" | "right" }[];
  rows: string[][];
  notice?: string;
};
export async function renderCoreIaReportPdf(
  view: CoreIaReportView,
  filename: string,
  now = new Date(),
): Promise<CoreIaReportAttachment> {
  const doc = new PDFDocument({
    size: "A4",
    margin: 40,
    bufferPages: true,
    autoFirstPage: false,
    info: { Title: view.title, Author: "Gestão Fácil" },
  });
  doc.registerFont("CoreRegular", "./public/fonts/Roboto-Regular.ttf");
  doc.registerFont("CoreBold", "./public/fonts/Roboto-Bold.ttf");
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c) => chunks.push(c));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
  });
  const width = 515.28;
  let y = 0;
  const text = (value: string) =>
    String(value ?? "")
      .replace(/[\u0000-\u0008\u000B-\u001F]/g, "")
      .replace(/[\u2010-\u2015]/g, "-");
  function page(first = false) {
    doc.addPage();
    doc
      .fillColor("#2563EB")
      .font("CoreBold")
      .fontSize(10)
      .text("GESTÃO FÁCIL", 40, 32, { lineBreak: false });
    doc
      .fillColor("#64748B")
      .font("CoreRegular")
      .fontSize(8)
      .text(financialFormat(now, "dd/MM/yyyy HH:mm"), 360, 34, {
        width: 195,
        align: "right",
        lineBreak: false,
      });
    doc
      .strokeColor("#DBEAFE")
      .lineWidth(2)
      .moveTo(40, 53)
      .lineTo(555, 53)
      .stroke();
    y = 66;
    doc
      .fillColor("#0F172A")
      .font("CoreBold")
      .fontSize(first ? 19 : 13)
      .text(text(view.title), 40, y, { width });
    y = doc.y + 7;
    if (first) {
      doc
        .font("CoreRegular")
        .fontSize(9)
        .fillColor("#475569")
        .text(
          text([view.organization, view.subtitle].filter(Boolean).join(" | ")),
          40,
          y,
          { width },
        );
      y = doc.y + 10;
      for (const criterion of view.criteria) {
        doc.fontSize(8).text(text(criterion), 40, y, { width });
        y = doc.y + 4;
      }
      y += 7;
      const metricWidth = width / Math.max(1, view.metrics.length);
      view.metrics.forEach((metric, i) => {
        const x = 40 + i * metricWidth;
        doc.roundedRect(x, y, metricWidth - 7, 51, 5).fill("#EFF6FF");
        doc
          .fillColor("#475569")
          .font("CoreRegular")
          .fontSize(8)
          .text(text(metric.label), x + 8, y + 8, {
            width: metricWidth - 22,
            height: 17,
          });
        doc
          .fillColor("#0F172A")
          .font("CoreBold")
          .fontSize(11)
          .text(text(metric.value), x + 8, y + 29, {
            width: metricWidth - 22,
            height: 15,
            ellipsis: true,
          });
      });
      y += 65;
      if (view.notice) {
        doc
          .font("CoreRegular")
          .fontSize(8)
          .fillColor("#92400E")
          .text(text(view.notice), 40, y, { width });
        y = doc.y + 10;
      }
    }
    header();
  }
  function header() {
    doc.rect(40, y, width, 25).fill("#E2E8F0");
    let x = 40;
    for (const c of view.columns) {
      doc
        .font("CoreBold")
        .fontSize(8)
        .fillColor("#334155")
        .text(text(c.label), x + 6, y + 8, {
          width: c.width - 12,
          align: c.align ?? "left",
          lineBreak: false,
        });
      x += c.width;
    }
    y += 25;
  }
  page(true);
  if (!view.rows.length) {
    doc
      .font("CoreRegular")
      .fontSize(10)
      .fillColor("#64748B")
      .text("Nenhum registro encontrado para estes filtros.", 46, y + 18, {
        width: width - 12,
      });
  }
  view.rows.forEach((row, index) => {
    doc.font("CoreRegular").fontSize(8.5);
    const heights = row.map((value, i) =>
      Math.min(
        58,
        doc.heightOfString(text(value), { width: view.columns[i].width - 12 }),
      ),
    );
    const height = Math.max(30, ...heights.map((h) => h + 14));
    if (y + height > 786) page();
    if (index % 2 === 0) doc.rect(40, y, width, height).fill("#F8FAFC");
    let x = 40;
    row.forEach((value, i) => {
      const c = view.columns[i];
      doc
        .fillColor("#0F172A")
        .font("CoreRegular")
        .fontSize(8.5)
        .text(text(value), x + 6, y + 7, {
          width: c.width - 12,
          height: height - 12,
          align: c.align ?? "left",
          ellipsis: true,
        });
      x += c.width;
    });
    y += height;
    doc
      .strokeColor("#E2E8F0")
      .lineWidth(0.5)
      .moveTo(40, y)
      .lineTo(555, y)
      .stroke();
  });
  const range = doc.bufferedPageRange();
  for (let n = range.start; n < range.start + range.count; n++) {
    doc.switchToPage(n);
    // O rodapé fica abaixo da margem do corpo; impedir paginação automática aqui.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font("CoreRegular")
      .fontSize(8)
      .fillColor("#64748B")
      .text(
        "Gerado pelo Core IA a partir dos dados autorizados do sistema.",
        40,
        813,
        { width: 425, lineBreak: false },
      );
    doc.text(`${n + 1} / ${range.count}`, 480, 813, {
      width: 75,
      align: "right",
      lineBreak: false,
    });
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  const buffer = await finished;
  if (buffer.length > 2 * 1024 * 1024)
    throw new Error(
      "O relatório excedeu o limite. Reduza o período ou refine os filtros.",
    );
  return {
    id: randomUUID(),
    title: view.title,
    name: filename,
    mimeType: "application/pdf",
    size: buffer.length,
    data: buffer.toString("base64"),
  };
}
