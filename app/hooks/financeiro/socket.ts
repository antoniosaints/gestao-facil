import { privateEventRoom } from '../../services/permissions/socketPolicy';
import { getIO } from "../../utils/socket";

export function sendFinanceiroUpdated(contaId: number, body?: any) {
  const io = getIO();
  io.to(privateEventRoom(contaId, "financeiro:updated")).emit("financeiro:updated", body);
}
