import test from "node:test";
import assert from "node:assert/strict";
import { createDrePdfBufferRenderer } from "../financeiro/drePdfExport";

const period = { inicio: new Date("2026-12-01T03:00:00Z"), fim: new Date("2027-01-01T02:59:59.999Z") };
test("captura o PDF padrão inteiro antes de anexar e identifica o modelo e o período", async () => {
  const calls: unknown[] = [];
  const render = createDrePdfBufferRenderer(Object.fromEntries([1, 2].map(model => [model, async (id: number, dates: typeof period, output: any) => {
    calls.push({ id, dates, model });
    output.setHeader("Content-Type", "application/pdf");
    output.write("%PDF-1.3\n");
    await new Promise(resolve => setImmediate(resolve));
    output.end(`Modelo 0${model}\n%%EOF`);
  }])) as Parameters<typeof createDrePdfBufferRenderer>[0]);
  for (const model of [1, 2] as const) {
    const r = await render(17, period, model);
    assert.equal(r.buffer.toString(), `%PDF-1.3\nModelo 0${model}\n%%EOF`);
    assert.equal(r.filename, `${model === 1 ? "dre" : "dre-v2"}_2026-12-01_a_2026-12-31.pdf`);
    assert.deepEqual(calls.at(-1), { id: 17, dates: period, model });
  }
});

test("não anexa um PDF parcial quando o gerador ou a transmissão falha", async () => {
  const render = createDrePdfBufferRenderer({
    1: async (_id, _dates, output) => { output.write("%PDF-"); throw new Error("Falha do gerador"); },
    2: async (_id, _dates, output) => { output.destroy(new Error("Falha da transmissão")); },
  });
  await assert.rejects(render(17, period, 1), /Falha do gerador/);
  await assert.rejects(render(17, period, 2), /Falha da transmissão/);
});

test("limita a memória do anexo sem truncar um relatório grande e chamá-lo de completo", async () => {
  const exporter: Parameters<typeof createDrePdfBufferRenderer>[0][1] = async (_id, _dates, output) => {
    output.end(Buffer.alloc(2 * 1024 * 1024 + 1));
  };
  const render = createDrePdfBufferRenderer({ 1: exporter, 2: exporter });
  await assert.rejects(render(17, period, 1), /2 MB/);
});
