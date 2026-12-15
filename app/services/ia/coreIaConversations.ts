import type { CustomData } from "../../helpers/getCustomRequest";
import type { CoreIaConversationStore } from "./coreIaConversationStore";
import { coreIaAgentFor } from "./coreIaAgents";
import { textOnlyHistory, type CoreIaChatInput } from "./coreIaProtocol";
import {
  coreIaTaskOpen,
  coreIaTaskRoute,
  coreIaTaskInput,
  coreIaMissingPrice,
  coreIaAwaitedFields,
  coreIaPublicTasks,
  newCoreIaTask,
  type CoreIaTask,
  type CoreIaRuntimeContext,
  type CoreIaConversation,
  type CoreIaTaskRouting,
} from "./coreIaTasks";
import { resolveCoreIaContext } from "./coreIaIntent";
import { clarifyCoreIaOperation } from "./coreIaOperationClarification";

type Dependencies = {
  store: CoreIaConversationStore;
  accessFingerprint?(request: CustomData): Promise<string>;
  authorizeTool?(request: CustomData, name: string, args?: unknown): Promise<void>;
  transcribe?(
    request: CustomData,
    prompt: string,
    audio: any,
  ): Promise<{ prompt: string; transcript: string }>;
  quota(contaId: number): Promise<void>;
  chat(
    request: CustomData,
    prompt: string,
    history: any[],
    image?: any,
    audio?: any,
    runtime?: CoreIaRuntimeContext,
  ): Promise<any>;
  select(input: any, request: CustomData, task?: CoreIaTask): Promise<any>;
  continueChoice(
    id: string,
    prompt: string,
    request: CustomData,
    task?: CoreIaTask,
  ): Promise<any>;
  decide(
    id: string,
    decision: "confirm" | "cancel",
    request: CustomData,
  ): Promise<any>;
};
const fail = (message: string, status = 410): never => {
  throw Object.assign(new Error(message), { status });
};
export class CoreIaConversations {
  constructor(private deps: Dependencies) {}
  async handle(input: CoreIaChatInput, request: CustomData) {
    return this.deps.store.run(input.conversationId, request, async (state) => {
      const accessFingerprint = await this.deps.accessFingerprint?.(request);
      if (accessFingerprint && state.accessFingerprint !== accessFingerprint) {
        // Previously returned private data must not become model context after
        // a demotion, a hidden menu or an app removal. Keep only allowed drafts.
        state.history = [];
        state.lookups = [];
        state.selectedRecords = [];
        delete state.operationQuestion;
        const allowed: CoreIaTask[] = [];
        for (const existing of state.tasks) {
          try {
            await this.deps.authorizeTool?.(request, existing.tool, existing.args);
            existing.history = [];
            existing.selected = [];
            allowed.push(existing);
          } catch (error) {
            if ((error as { status?: number })?.status !== 403) throw error;
          }
        }
        state.tasks = allowed;
        if (!allowed.some(t => t.id === state.activeTaskId)) state.activeTaskId = undefined;
        state.accessFingerprint = accessFingerprint;
      }
      let transcript: string | undefined;
      if (input.audio && this.deps.transcribe) {
        await this.deps.quota(request.contaId);
        const speech = await this.deps.transcribe(
          request,
          input.prompt,
          input.audio,
        );
        input = { ...input, prompt: speech.prompt, audio: undefined };
        transcript = speech.transcript;
      }
      let result: any, task: CoreIaTask | undefined;
      const userText =
        input.prompt ||
        (input.audio
          ? "Mensagem de voz"
          : input.image
            ? "Analisar imagem"
            : "");
      for (const t of state.tasks) {
        if (
          (t.status === "review" &&
            t.review &&
            Date.parse(t.review.expiresAt) < Date.now()) ||
          (t.status === "selection" &&
            t.choice &&
            Date.parse(t.choice.expiresAt) < Date.now())
        ) {
          t.status = "collecting";
          delete t.choice;
          delete t.review;
        }
      }
      if (input.confirmation) {
        delete state.operationQuestion;
        task = state.tasks.find((t) => t.review?.id === input.confirmation!.id);
        if (!task)
          fail("Esta revisão não pertence a uma tarefa desta conversa.");
        result = await this.deps.decide(
          input.confirmation.id,
          input.confirmation.decision,
          request,
        );
        if (result.outcome !== "processing")
          task!.status =
            input.confirmation.decision === "cancel" ? "cancelled" : "done";
        if (state.activeTaskId === task!.id && !coreIaTaskOpen(task!))
          state.activeTaskId = undefined;
      } else if (input.selection) {
        delete state.operationQuestion;
        task = state.tasks.find(
          (t) =>
            t.choice?.id === input.selection!.choiceId ||
            t.selectionIds?.includes(input.selection!.choiceId),
        );
        if (
          !task &&
          !state.lookups?.some((c) => c.id === input.selection!.choiceId)
        )
          return fail(
            "Esta seleção não está ativa nesta conversa. Retome a tarefa para continuar.",
          );
        if (!task) result = await this.deps.select(input.selection, request);
        else {
          state.activeTaskId = task.id;
          if (task.choice?.id !== input.selection.choiceId)
            result = {
              reply:
                "Esta seleção já foi processada. Confira o estado atual da tarefa.",
              pendingActions:
                task.status === "review" && task.review ? [task.review] : [],
              selections:
                task.status === "selection" && task.choice ? [task.choice] : [],
            };
          else {
            result = await this.deps.select(input.selection, request, task);
            task.selectionIds = [
              ...new Set([
                ...(task.selectionIds ?? []),
                input.selection.choiceId,
              ]),
            ].slice(-20);
            if (input.selection.decision === "cancel")
              task.status = "cancelled";
          }
        }
      } else if (input.task) {
        delete state.operationQuestion;
        task = state.tasks.find(
          (t) => t.id === input.task!.id && coreIaTaskOpen(t),
        );
        if (!task) fail("Esta tarefa não está mais disponível.");
        if (input.task.decision === "cancel")
          result = await this.cancel(task!, request);
        else {
          state.activeTaskId = task!.id;
          result = await this.resume(task!, request);
        }
      } else {
        const clarification = clarifyCoreIaOperation(input.prompt, state);
        if (clarification.reply) result = { reply: clarification.reply, pendingActions: [] };
        else {
          input = { ...input, prompt: clarification.prompt };
          if (clarification.task && clarification.task.status !== "review")
            clarification.task.prompt = `${clarification.task.prompt}\n${clarification.prompt}`;
          const route: CoreIaTaskRouting = clarification.domain ? {
            context: {
              ...resolveCoreIaContext(input.prompt, []), mode: "cadastro",
              entity: clarification.domain === "financeiro" ? "lançamento financeiro" : "venda",
              writeTool: clarification.domain === "financeiro" ? "createLancamentoFinanceiro" as const : "createVendaNova" as const,
              continuingWrite: Boolean(clarification.task),
            },
            task: clarification.task,
            resume: clarification.task,
          } : coreIaTaskRoute(input.prompt, state);
          task = route.task ?? route.resume ?? route.cancel;
          if (
            route.context.mode === "cadastro" &&
            /\bordem de servi[cç]o\b/i.test(input.prompt)
          ) {
            task = undefined;
            state.activeTaskId = undefined;
            result = {
              reply:
                "O agente de serviços consulta ordens de serviço e cadastra serviços do catálogo. Para criar, faturar ou estornar uma OS, use Serviços > OS. Nenhuma operação foi preparada.",
              pendingActions: [],
            };
          } else if (route.ambiguousResume)
            result = {
              reply:
                "Escolha a tarefa que deseja retomar nos botões da conversa.",
              pendingActions: [],
            };
          else if (route.cancel)
            result = await this.cancel(route.cancel, request);
          else if (route.resume) {
            state.activeTaskId = route.resume.id;
            result = await this.resume(route.resume, request);
          } else {
            let intent = route.context;
            if (intent.mode === "cadastro" && intent.writeTool && !task) {
              if (state.tasks.filter(coreIaTaskOpen).length >= 8)
                fail(
                  "Há oito tarefas pendentes. Retome ou cancele uma delas antes de iniciar outra.",
                  422,
                );
              task = newCoreIaTask(intent.writeTool, input.prompt);
            await this.deps.authorizeTool?.(request, task.tool, task.args);
              state.tasks.push(task);
              if (
                /\b(esse|este|nesse|neste|desse|deste|essa|nesta)\b/i.test(
                  input.prompt,
                )
              )
                task.selected = (state.selectedRecords ?? [])
                  .filter(
                    (r) =>
                      (task!.domain === "produtos" && r.kind === "produto") ||
                      (task!.domain === "clientes" && r.kind === "cliente"),
                  )
                  .slice(-1);
            }
            state.activeTaskId = task?.id;
          if (task) await this.deps.authorizeTool?.(request, task.tool, task.args);
            if (task?.status === "review")
              result = {
                reply:
                  "Esta operação já está aguardando revisão. Confira os dados e use Confirmar ou Cancelar.",
                pendingActions: task.review ? [task.review] : [],
              };
            else {
              if (task && !input.image && !input.audio)
                coreIaTaskInput(task, input.prompt);
              if (task && !input.image && !input.audio)
                result = coreIaMissingPrice(task);
              if (task?.choice && !input.audio && !input.image)
                result = await this.deps.continueChoice(
                  task.choice.id,
                  input.prompt,
                  request,
                  task,
                );
              if (
                !task &&
                input.choiceContextId &&
                state.lookups?.some((c) => c.id === input.choiceContextId) &&
                intent.mode === "consulta" &&
                !input.image &&
                !input.audio
              )
                result = await this.deps.continueChoice(
                  input.choiceContextId,
                  input.prompt,
                  request,
                );
              if (!result) {
                await this.deps.quota(request.contaId);
                const runtime: CoreIaRuntimeContext = {
                  task,
                  domain: task?.domain ?? coreIaAgentFor(intent),
                  ...(!input.audio ? { intent } : {}),
                  ...(task
                    ? { records: task.selected, writeTool: task.tool }
                    : {}),
                };
                result = await this.deps.chat(
                  request,
                  input.prompt,
                  task?.history ?? state.history,
                  input.image,
                  input.audio,
                  runtime,
                );
                if (!task && runtime.task) {
                  task = runtime.task;
                  state.tasks.push(task);
                  state.activeTaskId = task.id;
                }
              }
            }
          }
        }
      }
      if (result.selectedRecord) {
        state.selectedRecords = [
          ...(state.selectedRecords ?? []).filter(
            (r) =>
              !(
                r.id === result.selectedRecord.id &&
                r.kind === result.selectedRecord.kind
              ),
          ),
          result.selectedRecord,
        ].slice(-20);
        delete result.selectedRecord;
      }
      if (!task && result.selections?.length)
        state.lookups = [...(state.lookups ?? []), ...result.selections].slice(
          -20,
        );
      if (task) this.capture(task, result, userText);
      if (task && !coreIaTaskOpen(task) && state.activeTaskId === task.id)
        state.activeTaskId = undefined;
      state.history = textOnlyHistory([
        ...state.history,
        {
          role: "user",
          parts: [
            {
              text:
                userText ||
                (input.confirmation
                  ? "Decisão sobre revisão"
                  : input.selection
                    ? "Escolha de cadastro"
                    : "Retomar ou cancelar tarefa"),
            },
          ],
        },
        { role: "model", parts: [{ text: result.reply }] },
      ]);
      state.tasks = state.tasks
        .filter(coreIaTaskOpen)
        .concat(state.tasks.filter((t) => !coreIaTaskOpen(t)).slice(-8));
      return {
        ...result,
        transcript: transcript ?? result.transcript,
        history: state.history,
        conversationId: state.id,
        tasks: coreIaPublicTasks(state),
        agent:
          task?.domain ??
          coreIaAgentFor(resolveCoreIaContext(input.prompt, state.history)),
      };
    });
  }
  private capture(task: CoreIaTask, result: any, prompt: string) {
    if (result.pendingActions?.length) {
      task.review = result.pendingActions[0];
      task.status = "review";
      delete task.choice;
    } else if (result.selections?.length) {
      task.choice = result.selections[0];
      task.status = "selection";
      delete task.review;
    } else if (coreIaTaskOpen(task) && task.status !== "review") {
      task.status = "collecting";
      delete task.choice;
      task.awaiting = coreIaAwaitedFields(task.tool, result.reply);
    }
    task.history = textOnlyHistory([
      ...task.history,
      { role: "user", parts: [{ text: prompt || "Continuação da tarefa" }] },
      { role: "model", parts: [{ text: result.reply }] },
    ]);
    task.updatedAt = new Date().toISOString();
  }
  private async resume(task: CoreIaTask, request: CustomData) {
    await this.deps.authorizeTool?.(request, task.tool, task.args);
    const missingPrice = coreIaMissingPrice(task);
    if (missingPrice) return missingPrice;
    if (task.status === "review" && task.review)
      return {
        reply:
          "Retomei a revisão desta tarefa. Confira os dados antes de confirmar.",
        pendingActions: [task.review],
      };
    if (task.status === "selection" && task.choice)
      return {
        reply:
          "Retomei a tarefa com os dados preservados. Continue a seleção abaixo.",
        selections: [task.choice],
        pendingActions: [],
      };
    await this.deps.quota(request.contaId);
    const intent = {
      ...resolveCoreIaContext(task.prompt, task.history),
      mode: "cadastro",
      writeTool: task.tool,
      continuingWrite: true,
    };
    return this.deps.chat(
      request,
      "Continue a tarefa com os dados já informados. Pergunte apenas o que falta ou prepare a revisão, sem executar.",
      task.history,
      undefined,
      undefined,
      {
        task,
        domain: task.domain,
        records: task.selected,
        writeTool: task.tool,
        intent,
      },
    );
  }
  private async cancel(task: CoreIaTask, request: CustomData) {
    if (task.review) {
      try {
        await this.deps.decide(task.review.id, "cancel", request);
      } catch (error: any) {
        if (error.status !== 410) throw error;
      }
    } else if (task.choice) {
      try {
        await this.deps.select(
          { choiceId: task.choice.id, decision: "cancel" },
          request,
          task,
        );
      } catch (error: any) {
        if (error.status !== 410) throw error;
      }
    }
    task.status = "cancelled";
    return {
      reply: "Tarefa cancelada. Nenhuma nova operação foi realizada.",
      pendingActions: [],
    };
  }
}
