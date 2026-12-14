import { randomUUID } from "node:crypto";
import type Redis from "ioredis";
import type { CustomData } from "../../helpers/getCustomRequest";
import type { CoreIaConversation } from "./coreIaTasks";
export type CoreIaConversationStore = {
  run<T>(
    id: string | undefined,
    request: CustomData,
    work: (state: CoreIaConversation) => Promise<T>,
  ): Promise<T>;
};
export const coreIaConversationKey = (id: string, request: CustomData) =>
  `core-ia:conversation:${request.contaId}:${request.userId}:${id}`;
export function createCoreIaConversationStore(
  redis: Pick<Redis, "get" | "set" | "eval">,
): CoreIaConversationStore {
  return {
    async run(id, request, work) {
      const conversationId = id ?? randomUUID(),
        key = coreIaConversationKey(conversationId, request),
        lock = `${key}:lock`,
        token = randomUUID();
      if (!(await redis.set(lock, token, "EX", 180, "NX")))
        throw Object.assign(
          new Error(
            "A conversa está sendo processada. Aguarde e tente novamente.",
          ),
          { status: 409 },
        );
      try {
        const raw = await redis.get(key);
        if (id && !raw)
          throw Object.assign(
            new Error(
              "Esta conversa expirou. Inicie uma nova conversa; nenhuma tarefa será executada automaticamente.",
            ),
            { status: 410 },
          );
        const state: CoreIaConversation = raw
          ? JSON.parse(raw)
          : { id: conversationId, history: [], tasks: [] };
        const result = await work(state);
        const saved = await redis.eval(
          `if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end redis.call('SET', KEYS[1], ARGV[2], 'EX', 86400) redis.call('DEL', KEYS[2]) return 1`,
          2,
          key,
          lock,
          token,
          JSON.stringify(state),
        );
        if (Number(saved) !== 1)
          throw Object.assign(
            new Error(
              "O processamento da conversa expirou. Confira a tarefa antes de tentar novamente.",
            ),
            { status: 409 },
          );
        return result;
      } finally {
        await redis.eval(
          `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`,
          1,
          lock,
          token,
        );
      }
    },
  };
}
