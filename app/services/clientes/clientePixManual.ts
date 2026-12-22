import { QrCodePix } from "../qrcodeGenerator";
import { cobrancaError } from "./clienteCobrancaPolicy";
export function criarPixManual(
  chaveSalva: string | null | undefined,
  chaveEsperada: unknown,
  total: number,
  recebedor: string,
) {
  const chave = chaveSalva?.trim();
  if (!chave)
    throw cobrancaError(
      "Cadastre a chave PIX nas configurações da conta para incluir PIX manual.",
      422,
      "pix_manual_sem_chave",
    );
  if (chaveEsperada !== chave)
    throw cobrancaError(
      "A chave PIX mudou. Reabra a exportação e confira a chave salva.",
    );
  try {
    return {
      chave,
      payload: QrCodePix({
        version: "01",
        key: chave,
        city: "SAO PAULO",
        name: recebedor,
        value: total,
      }).payload(),
    };
  } catch {
    throw cobrancaError(
      "A chave PIX das configurações não gerou um QR Code válido. Revise a chave.",
      422,
      "pix_manual_invalido",
    );
  }
}
