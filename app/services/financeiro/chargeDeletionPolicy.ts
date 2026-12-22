type ChargeStatus = "PENDENTE" | "EFETIVADO" | "ESTORNADO" | "CANCELADO";

const DEFAULT_DELETABLE_STATUSES: ChargeStatus[] = ["CANCELADO", "ESTORNADO"];

export type CheckoutLinkCharge = {
  gateway?: string | null;
  idCobranca?: string | null;
  externalLink?: string | null;
  pixCopiaCola?: string | null;
};

/** Um URL também existe em PIX/boleto; apenas referências de checkout são links. */
export function isCheckoutLinkCharge(charge?: CheckoutLinkCharge) {
  return Boolean(
    charge?.gateway === "mercadopago" &&
      !charge.pixCopiaCola &&
      (/^CC[PL]_.+$/i.test(charge.idCobranca || "") ||
        (charge.externalLink &&
          /^\d+-[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(
            charge.idCobranca || "",
          ))),
  );
}

export function canDeleteOperationalCharge(
  status: ChargeStatus,
  isRoot: boolean,
  charge?: CheckoutLinkCharge,
) {
  if (DEFAULT_DELETABLE_STATUSES.includes(status)) return true;
  if (status === "EFETIVADO") return false;
  if (status === "PENDENTE" && isCheckoutLinkCharge(charge)) return true;
  return isRoot;
}

export function getOperationalChargeDeleteBlockedMessage(isRoot: boolean) {
  if (isRoot) {
    return "Cobranças efetivadas não podem ser apagadas sem estorno para preservar o histórico financeiro.";
  }

  return "Exclua apenas links de checkout pendentes ou cobranças canceladas/estornadas. PIX e boletos pendentes precisam ser cancelados antes da exclusão.";
}
