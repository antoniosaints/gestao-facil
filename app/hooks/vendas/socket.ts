import { privateEventRoom } from '../../services/permissions/socketPolicy';
import { getIO } from "../../utils/socket";

export const sendUpdateTable = async (contaId: number, body?: any) => {
  const io = getIO();
  io.to(privateEventRoom(contaId, "vendas:updatetable")).emit("vendas:updatetable", body);
};
