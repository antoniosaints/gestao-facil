import { prisma } from "../utils/prisma";
import { CustomData } from "./getCustomRequest";
import { legacyPermissionAllows } from "../services/permissions/legacyPolicy";

export const hasPermission = async (dataLogged: CustomData, permission: number) => {
  const usuario = await prisma.usuarios.findUniqueOrThrow({
    where: { id: dataLogged.userId, contaId: dataLogged.contaId },
  });
  return legacyPermissionAllows(usuario, dataLogged, permission);
};
