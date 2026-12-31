import { refreshAccountSocketAccess, getIO } from "../../utils/socket";

export async function sendSessionUpdated(contaId: number, body?: any) {
  await refreshAccountSocketAccess(contaId);
  const io = getIO();
  io.to(`conta:${contaId}`).emit("sessao:updated", body);
}
