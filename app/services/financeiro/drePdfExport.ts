import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { financialDateKey } from "../../helpers/financialDate";

export type DrePdfOutput = Writable & {
  setHeader(name: string, value: string | number | readonly string[]): unknown;
};
export type DrePdfPeriodo = { inicio: Date; fim: Date };
export type DrePdfExporter = (contaId: number, periodo: DrePdfPeriodo, output: DrePdfOutput, clienteId?: number) => Promise<void>;
export type DrePdfBufferRenderer = (contaId: number, periodo: DrePdfPeriodo, modelo: 1 | 2) => Promise<{ buffer: Buffer; filename: string }>;

/** Captura os mesmos geradores usados nas respostas HTTP, sem recriar o layout. */
export function createDrePdfBufferRenderer(exporters: Record<1 | 2, DrePdfExporter>): DrePdfBufferRenderer {
  return async (contaId, periodo, modelo) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const output = Object.assign(new Writable({
      write(chunk, _encoding, done) {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) return done(new Error("O DRE excedeu o limite de 2 MB do chat. Refine o período ou exporte pela tela financeira."));
        chunks.push(Buffer.from(chunk));
        done();
      },
    }), { setHeader() {} });
    try {
      await Promise.all([finished(output), exporters[modelo](contaId, periodo, output)]);
    } catch (error) {
      output.destroy();
      throw error;
    }
    return {
      buffer: Buffer.concat(chunks),
      filename: `${modelo === 2 ? "dre-v2" : "dre"}_${financialDateKey(periodo.inicio)}_a_${financialDateKey(periodo.fim)}.pdf`,
    };
  };
}
