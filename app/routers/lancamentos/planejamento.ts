import {
  Router,
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { z } from "zod";
import multer from "multer";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { authenticateJWT } from "../../middlewares/auth";
import {
  getCustomRequest,
  type CustomData,
} from "../../helpers/getCustomRequest";
import { hasPermission } from "../../helpers/userPermission";
import { prisma } from "../../utils/prisma";
import { handleError } from "../../utils/handleError";
import { sendFinanceiroUpdated } from "../../hooks/financeiro/socket";
import { PlanejamentoFinanceiroService } from "../../services/financeiro/planejamentoService";
import {
  caixinhaSchema,
  cartaoSchema,
  movimentoCaixinhaSchema,
  pagamentoFaturaSchema,
} from "../../services/financeiro/planejamentoSchemas";
import { fail } from "../../services/financeiro/planejamentoPolicy";
import {
  buildScopedUploadKey,
  deleteStoredFile,
  uploadPublicFile,
} from "../../services/uploads/fileStorageService";

export const routerPlanejamento = Router();
const service = new PlanejamentoFinanceiroService(prisma);
const idSchema = z.coerce.number().int().positive().max(2147483647);
const id = (req: Request) => idSchema.parse(req.params.id);
const page = (req: Request) =>
  z.coerce.number().int().min(1).max(100000).default(1).parse(req.query.page);
const endpoint =
  (
    fn: (req: Request, context: CustomData) => Promise<unknown>,
    mutation = false,
  ) =>
  async (req: Request, res: Response) => {
    try {
      const context = getCustomRequest(req).customData;
      const data = await fn(req, context);
      if (mutation)
        sendFinanceiroUpdated(context.contaId, {
          reason: "planejamento-atualizado",
        });
      res.json({ message: "Operação concluída.", data });
    } catch (error) {
      handleError(res, error);
    }
  };
// Middleware restrito às rotas do planejamento: não interfere nas demais permissões do financeiro.
const acesso = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!(await hasPermission(getCustomRequest(req).customData, 3)))
      return void res
        .status(403)
        .json({
          message: "Sem permissão para acessar o planejamento financeiro.",
        });
    next();
  } catch (error) {
    handleError(res, error);
  }
};
const guard = [authenticateJWT, acesso];
routerPlanejamento.get(
  "/caixinhas",
  ...guard,
  endpoint((_, c) => service.caixinhas(c.contaId)),
);
routerPlanejamento.post(
  "/caixinhas",
  ...guard,
  endpoint(
    (r, c) => service.salvarCaixinha(c.contaId, caixinhaSchema.parse(r.body)),
    true,
  ),
);
routerPlanejamento.put(
  "/caixinhas/:id",
  ...guard,
  endpoint(
    (r, c) =>
      service.salvarCaixinha(c.contaId, caixinhaSchema.parse(r.body), id(r)),
    true,
  ),
);
routerPlanejamento.delete(
  "/caixinhas/:id",
  ...guard,
  endpoint((r, c) => service.excluirCaixinha(c.contaId, id(r)), true),
);
routerPlanejamento.get(
  "/caixinhas/:id/movimentos",
  ...guard,
  endpoint((r, c) => service.movimentos(c.contaId, id(r), page(r))),
);
routerPlanejamento.post(
  "/caixinhas/:id/movimentos",
  ...guard,
  endpoint(
    (r, c) =>
      service.movimentar(
        c.contaId,
        c.userId,
        id(r),
        movimentoCaixinhaSchema.parse(r.body),
      ),
    true,
  ),
);
routerPlanejamento.get("/cartoes/select2", ...guard, async (r, res) => {
  try {
    const { contaId } = getCustomRequest(r).customData;
    const search = z.string().max(150).default("").parse(r.query.search);
    const rows = await prisma.cartaoCredito.findMany({
      where: {
        contaId,
        ativo: true,
        excluidoEm: null,
        ...(r.query.id
          ? { id: idSchema.parse(r.query.id) }
          : { nome: { contains: search } }),
      },
      select: { id: true, nome: true },
      take: 30,
      orderBy: { nome: "asc" },
    });
    res.json({ results: rows.map((row) => ({ id: row.id, label: row.nome })) });
  } catch (error) {
    handleError(res, error);
  }
});
routerPlanejamento.get(
  "/cartoes",
  ...guard,
  endpoint((_, c) => service.cartoes(c.contaId)),
);
routerPlanejamento.post(
  "/cartoes",
  ...guard,
  endpoint(
    (r, c) => service.salvarCartao(c.contaId, cartaoSchema.parse(r.body)),
    true,
  ),
);
routerPlanejamento.put(
  "/cartoes/:id",
  ...guard,
  endpoint(
    (r, c) =>
      service.salvarCartao(c.contaId, cartaoSchema.parse(r.body), id(r)),
    true,
  ),
);
routerPlanejamento.delete(
  "/cartoes/:id",
  ...guard,
  endpoint((r, c) => service.excluirCartao(c.contaId, id(r)), true),
);
routerPlanejamento.get(
  "/cartoes/lancamentos-disponiveis",
  ...guard,
  endpoint((r, c) =>
    service.lancamentosDisponiveis(
      c.contaId,
      z.string().max(150).default("").parse(r.query.search),
      page(r),
    ),
  ),
);
routerPlanejamento.get(
  "/cartoes/lancamentos/:id/vinculo",
  ...guard,
  endpoint((r, c) => service.vinculoLancamento(c.contaId, id(r))),
);
routerPlanejamento.post(
  "/cartoes/lancamentos/:id/vinculo",
  ...guard,
  endpoint(
    (r, c) =>
      service.vincular(c.contaId, idSchema.parse(r.body.cartaoId), id(r), z.string().regex(/^[a-f0-9]{64}$/).optional().parse(r.body.confirmacaoLimiteCartao)),
    true,
  ),
);
routerPlanejamento.post(
  "/cartoes/lancamentos/:id/recalcular-vinculo",
  ...guard,
  endpoint((r, c) => service.recalcularVinculo(c.contaId, id(r)), true),
);
routerPlanejamento.delete(
  "/cartoes/lancamentos/:id/vinculo",
  ...guard,
  endpoint((r, c) => service.desvincular(c.contaId, id(r)), true),
);
routerPlanejamento.get(
  "/cartoes/:id/faturas",
  ...guard,
  endpoint((r, c) => service.faturas(c.contaId, id(r), page(r))),
);
routerPlanejamento.get(
  "/faturas-cartao/:id",
  ...guard,
  endpoint((r, c) => service.detalheFatura(c.contaId, id(r))),
);
routerPlanejamento.post(
  "/faturas-cartao/:id/pagamento",
  ...guard,
  endpoint(
    (r, c) =>
      service.pagarFatura(
        c.contaId,
        id(r),
        pagamentoFaturaSchema.parse(r.body),
      ),
    true,
  ),
);
routerPlanejamento.post(
  "/faturas-cartao/:id/efetivar",
  ...guard,
  endpoint((r, c) => service.efetivarFatura(c.contaId, id(r)), true),
);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_, file, done) =>
    done(
      null,
      ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(
        file.mimetype,
      ),
    ),
});
routerPlanejamento.post("/caixinhas/:id/imagem", ...guard, (req, res) => {
  upload.single("imagem")(req, res, async (error) => {
    let newReference: string | undefined;
    try {
      if (error)
        fail(
          "Não foi possível receber a imagem. Use JPG, PNG, GIF ou WebP até 5 MB.",
        );
      if (!req.file)
        fail("Selecione uma imagem JPG, PNG, GIF ou WebP até 5 MB.");
      const { contaId } = getCustomRequest(req).customData;
      const row = await prisma.caixinha.findFirst({
        where: { id: id(req), contaId, excluidaEm: null },
      });
      if (!row) fail("Caixinha não encontrada.", 404);
      const body = await sharp(req.file.buffer, { limitInputPixels: 40000000 })
        .rotate()
        .resize(600, 600, { fit: "cover", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      const stored = await uploadPublicFile({
        key: buildScopedUploadKey(
          contaId,
          `financeiro/caixinhas/${row.id}`,
          `${randomUUID()}.webp`,
        ),
        body,
        contentType: "image/webp",
        cacheControl: "public, max-age=31536000, immutable",
      });
      newReference = stored.reference;
      await prisma.caixinha.update({
        where: { id: row.id },
        data: { imagem: stored.reference },
      });
      newReference = undefined;
      if (row.imagem) await deleteStoredFile(row.imagem).catch(() => {});
      sendFinanceiroUpdated(contaId, { reason: "caixinha-imagem-atualizada" });
      res.json({ data: { imagem: stored.reference } });
    } catch (cause) {
      if (newReference) await deleteStoredFile(newReference).catch(() => {});
      handleError(res, cause);
    }
  });
});
routerPlanejamento.delete(
  "/caixinhas/:id/imagem",
  ...guard,
  endpoint(async (r, c) => {
    const row = await prisma.caixinha.findFirst({
      where: { id: id(r), contaId: c.contaId, excluidaEm: null },
    });
    if (!row) fail("Caixinha não encontrada.", 404);
    await prisma.caixinha.update({
      where: { id: row.id },
      data: { imagem: null },
    });
    if (row.imagem) await deleteStoredFile(row.imagem).catch(() => {});
    return { id: row.id };
  }, true),
);
