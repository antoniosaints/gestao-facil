import type { Request, Response } from "express";
import type { CustomData } from "../../helpers/getCustomRequest";
import { coreIaChatSchema, textOnlyHistory } from "./coreIaProtocol";

export type CoreIaHttpDependencies = {
  access(request: CustomData): Promise<boolean>;
  quota(contaId: number): Promise<void>;
  chat(
    request: CustomData,
    prompt: string,
    history: any[],
    image?: any,
    audio?: any,
  ): Promise<any>;
  decide(
    id: string,
    decision: "confirm" | "cancel",
    request: CustomData,
  ): Promise<{ reply?: string; actionId: string }>;
  onError(res: Response, error: unknown): void;
  lookup?(input: any, request: CustomData): Promise<any>;
  select?(input: any, request: CustomData): Promise<any>;
  continueChoice?(id: string, prompt: string, request: CustomData): Promise<any>;
  conversation?(input: import("./coreIaProtocol").CoreIaChatInput, request: CustomData): Promise<any>;
};
export function createCoreIaChatHandler(deps: CoreIaHttpDependencies) {
  return async (req: Request, res: Response): Promise<any> => {
    try {
      const custom = (req as Request & { customData: CustomData }).customData;
      if (!custom?.contaId || !custom.userId)
        return res.status(401).json({ message: "Autenticação necessária." });
      if (!(await deps.access(custom)))
        return res
          .status(403)
          .json({ message: "O Core IA não está disponível para seu usuário. Verifique as permissões, a visibilidade e a ativação do app com o administrador." });
      const parsed = coreIaChatSchema.safeParse(req.body);
      if (!parsed.success)
        return res
          .status(422)
          .json({
            message: parsed.error.issues
              .map((issue) => issue.message)
              .join(", "),
          });
      const data = parsed.data;
      let result: any;
      if (deps.conversation && !data.lookup && (!data.selection && !data.confirmation || data.conversationId) && (data.conversationId || data.history.length === 0)) {
        result = await deps.conversation(data, custom);
      } else if (data.task) {
        throw Object.assign(new Error("Esta tarefa exige uma conversa ativa."), { status: 422 });
      } else if (data.lookup || data.selection) {
        const handler = data.lookup ? deps.lookup : deps.select;
        if (!handler) throw Object.assign(new Error("Seleção indisponível."), { status: 503 });
        result = await handler(data.lookup ?? data.selection, custom);
      } else if (data.confirmation) {
        result = await deps.decide(
          data.confirmation.id,
          data.confirmation.decision,
          custom,
        );
        result = {
          ...result,
          pendingActions: [],
          history: textOnlyHistory([
            ...data.history,
            {
              role: "user",
              parts: [
                {
                  text:
                    data.confirmation.decision === "confirm"
                      ? "Confirmar operação revisada"
                      : "Cancelar operação revisada",
                },
              ],
            },
            {
              role: "model",
              parts: [{ text: result.reply || "Operação processada." }],
            },
          ]),
        };
      } else {
        if (data.choiceContextId && !data.image && !data.audio && deps.continueChoice)
          result = await deps.continueChoice(data.choiceContextId, data.prompt, custom);
        if (!result) {
          await deps.quota(custom.contaId);
          result = await deps.chat(
          custom,
          data.prompt,
          data.history,
          data.image,
          data.audio,
          );
        }
      }
      return res
        .status(200)
        .json({ status: 200, message: "Sucesso", data: result });
    } catch (error) {
      deps.onError(res, error);
    }
  };
}
