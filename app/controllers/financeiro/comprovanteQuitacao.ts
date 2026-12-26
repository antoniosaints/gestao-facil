import type { Request, Response } from "express";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { prisma } from "../../utils/prisma";
import { handleError } from "../../utils/handleError";
import {
  carregarComprovanteQuitacao,
  parseComprovanteInput,
} from "../../services/financeiro/comprovanteQuitacaoService";
import { gerarComprovanteQuitacaoPdf } from "../../services/financeiro/comprovanteQuitacaoPdf";
import { resolveRenderableImageSource } from "../../services/uploads/fileStorageService";

function exportar(escopo: "lancamento" | "parcela") {
  return async (req: Request, res: Response): Promise<any> => {
    try {
      const input = parseComprovanteInput(req.params.id, req.body);
      const { contaId } = getCustomRequest(req).customData;
      const data = await carregarComprovanteQuitacao(
        prisma,
        contaId,
        input.id,
        escopo,
      );
      let logo: string | Buffer | undefined;
      if (data.empresa.profile) {
        try {
          logo = await resolveRenderableImageSource(data.empresa.profile);
        } catch {
          /* Logo indisponível não impede a emissão. */
        }
      }
      const pdf = await gerarComprovanteQuitacaoPdf(data, { ...input, logo });
      const name = `comprovante-${escopo}-${input.id}-${input.formato}.pdf`;
      return res
        .type("application/pdf")
        .set("Cache-Control", "private, no-store")
        .set("X-Content-Type-Options", "nosniff")
        .attachment(name)
        .send(pdf);
    } catch (error) {
      return handleError(res, error);
    }
  };
}
export const gerarComprovanteLancamentoPdf = exportar("lancamento");
export const gerarComprovanteParcelaPdf = exportar("parcela");
