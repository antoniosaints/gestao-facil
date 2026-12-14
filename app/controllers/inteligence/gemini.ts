import { handleError } from "../../utils/handleError";
import { callChatGeminiService, decideCoreIaAction, coreIaChoices, coreIaConversations } from "../../external/gemini/callGemini";
import { contaHasActiveModule } from "../../services/contas/storeModulesService";
import { iaUsageService, IaQuotaExcededError } from "../../services/ia/iaUsageService";
import { createCoreIaChatHandler } from "../../services/ia/coreIaHttpHandler";

export const callChatGemini = createCoreIaChatHandler({
  access: request => contaHasActiveModule(request.contaId, "core-ia"),
  quota: contaId => iaUsageService.assertWithinQuota(contaId),
  chat: callChatGeminiService,
  conversation: (input, request) => coreIaConversations.handle(input, request),
  decide: decideCoreIaAction,
  lookup: (input, request) => coreIaChoices.lookup(input, request),
  select: (input, request) => coreIaChoices.select(input, request),
  continueChoice: (id, prompt, request) => coreIaChoices.continue(id, prompt, request),
  onError(res, error) {
    if (error instanceof Error && [403, 409, 410, 422].includes(Number((error as any).status))) { res.status((error as any).status).json({ message: error.message }); return; }
    if (error instanceof IaQuotaExcededError) { res.status(429).json({ message: error.message }); return; }
    handleError(res, error);
  },
});
