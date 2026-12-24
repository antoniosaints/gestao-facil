import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { formatFinancialDate } from "../../helpers/financialDate";
import { valorEmCentavos } from "./clienteCobrancaPolicy";

type DadosPdf = {
  empresa: {
    nome: string;
    documento?: string | null;
    email?: string | null;
    telefone?: string | null;
  };
  cliente: { nome: string; documento?: string | null; Uid?: string | null };
  inicio: string;
  fim: string;
  parcelas: {
    id: number;
    numero: number;
    descricao?: string | null;
    valor: unknown;
    vencimento: Date;
    lancamento: { Uid: string; descricao: string };
  }[];
  paymentLink?: string;
  pixManual?: { chave: string; payload: string };
  pixGateway?: string;
};
const money = (value: number) =>
  value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export async function gerarPdfDividasCliente(input: DadosPdf): Promise<Buffer> {
  const qrTarget = input.pixManual?.payload || input.pixGateway || input.paymentLink;
  const qr = qrTarget
    ? await QRCode.toBuffer(qrTarget, { width: 180, margin: 1 })
    : null;
  const doc = new PDFDocument({
    size: "A4",
    margin: 44,
    bufferPages: true,
    info: { Title: `Valores em aberto - ${input.cliente.nome}` },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const left = 44,
    right = 551,
    width = 507;
  const space = (height: number) => {
    if (doc.y + height > 770) {
      doc.addPage();
      doc.x = left;
      doc.y = 44;
    }
  };
  const text = (value: string, size = 10, bold = false) => {
    doc
      .font(bold ? "Helvetica-Bold" : "Helvetica")
      .fontSize(size)
      .text(value, left, doc.y, { width });
  };
  doc.fillColor("#0F172A");
  text(input.empresa.nome, 19, true);
  doc.moveDown(0.3);
  text(
    [input.empresa.documento, input.empresa.email, input.empresa.telefone]
      .filter(Boolean)
      .join(" | "),
    9,
  );
  doc.moveDown();
  text("Demonstrativo de valores em aberto", 15, true);
  doc.moveDown(0.45);
  text(`Cliente: ${input.cliente.nome}`, 11, true);
  if (input.cliente.documento) text(`Documento: ${input.cliente.documento}`);
  text(
    `Vencimentos de ${formatFinancialDate(input.inicio)} a ${formatFinancialDate(input.fim)}`,
  );
  text(
    `Emitido em ${formatFinancialDate(new Date())} | ${input.parcelas.length} parcela(s) selecionada(s)`,
  );
  doc.moveDown();
  const header = () => {
    const y = doc.y;
    doc.rect(left, y, width, 23).fill("#EFF6FF");
    doc.fillColor("#334155").font("Helvetica-Bold").fontSize(9);
    doc.text("DESCRIÇÃO / REFERÊNCIA", left + 8, y + 7, { width: 290 });
    doc.text("VENCIMENTO", left + 310, y + 7, { width: 90 });
    doc.text("VALOR", right - 90, y + 7, { width: 82, align: "right" });
    doc.y = y + 32;
    doc.x = left;
  };
  header();
  for (const p of input.parcelas) {
    const label =
      p.lancamento.descricao +
      (p.descricao && p.descricao !== p.lancamento.descricao
        ? ` - ${p.descricao}`
        : "");
    doc.font("Helvetica").fontSize(10);
    const height = Math.max(42, doc.heightOfString(label, { width: 290 }) + 25);
    if (doc.y + height > 770) {
      doc.addPage();
      doc.y = 44;
      header();
    }
    const y = doc.y;
    doc
      .fillColor("#0F172A")
      .font("Helvetica")
      .fontSize(10)
      .text(label, left + 8, y, { width: 290 });
    doc
      .fillColor("#64748B")
      .fontSize(8)
      .text(
        `${p.lancamento.Uid} | Parcela ${p.numero} | #${p.id}`,
        left + 8,
        doc.y + 3,
        { width: 290 },
      );
    doc
      .fillColor("#334155")
      .fontSize(9)
      .text(formatFinancialDate(p.vencimento), left + 310, y, { width: 90 });
    doc
      .font("Helvetica-Bold")
      .text(money(valorEmCentavos(p.valor as any) / 100), right - 90, y, {
        width: 82,
        align: "right",
      });
    doc
      .moveTo(left, y + height - 8)
      .lineTo(right, y + height - 8)
      .strokeColor("#E2E8F0")
      .stroke();
    doc.y = y + height;
    doc.x = left;
  }
  space(qr ? 270 : 110);
  const y = doc.y + 5;
  doc.rect(left, y, width, 58).fill("#F0FDF4");
  doc
    .fillColor("#166534")
    .font("Helvetica-Bold")
    .fontSize(11)
    .text("TOTAL SELECIONADO", left + 12, y + 12, { width: 280 });
  const total =
    input.parcelas.reduce(
      (sum, p) => sum + valorEmCentavos(p.valor as any),
      0,
    ) / 100;
  doc
    .fontSize(18)
    .text(money(total), right - 185, y + 16, { width: 170, align: "right" });
  doc.y = y + 75;
  doc.x = left;
  doc.fillColor("#475569");
  text(
    "Este demonstrativo contém somente as parcelas selecionadas, pendentes na emissão. Não é comprovante de pagamento.",
    9,
  );
  if (qr) {
    space(150);
    const qy = doc.y + 12;
    doc.image(qr, left, qy, { width: 105 });
    doc
      .fillColor("#0F172A")
      .font("Helvetica-Bold")
      .fontSize(12)
      .text(
        input.pixManual
          ? "Pagamento por PIX manual"
          : input.pixGateway ? "Pagamento por PIX · Mercado Pago" : "Pague pelo Mercado Pago",
        left + 120,
        qy + 6,
        { width: 380 },
      );
    doc
      .font("Helvetica")
      .fontSize(10)
      .text(
        input.pixManual
          ? `Chave PIX: ${input.pixManual.chave}\nConfira o recebedor e o valor. Envie o comprovante para conferência manual.`
          : input.pixGateway ? "Escaneie o QR Code no aplicativo do banco. Confira o recebedor e o valor antes de pagar. A confirmação será automática."
          : "Abra o checkout e escolha PIX, boleto ou outro meio disponível. Confira o recebedor e o valor antes de pagar.",
        left + 120,
        qy + 28,
        { width: 365 },
      );
    if (input.paymentLink && !input.pixManual)
      doc
        .fillColor("#2563EB")
        .text("Abrir link de pagamento", left + 120, qy + 75, {
          width: 365,
          link: input.paymentLink,
          underline: true,
        });
  }
  const pages = doc.bufferedPageRange();
  for (let index = 0; index < pages.count; index++) {
    doc.switchToPage(index);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font("Helvetica")
      .fontSize(8)
      .fillColor("#64748B")
      .text(
        `Página ${index + 1} de ${pages.count}`,
        left,
        doc.page.height - 28,
        { width, align: "right", lineBreak: false },
      );
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return result;
}
