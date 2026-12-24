import Decimal from "decimal.js";
import { startOfDay } from "../../helpers/financialDate";

export function totaisCobrancaCliente(parcelas: {
  pago: boolean; valor: Decimal.Value; valorPago: Decimal.Value | null; vencimento: Date;
}[], hoje = new Date()) {
  let totalPago = new Decimal(0), totalAtrasado = new Decimal(0);
  for (const p of parcelas) {
    const pago = new Decimal(p.valorPago ?? (p.pago ? p.valor : 0));
    totalPago = totalPago.plus(pago);
    if (!p.pago && startOfDay(p.vencimento) < startOfDay(hoje)) {
      totalAtrasado = totalAtrasado.plus(Decimal.max(0, new Decimal(p.valor).minus(pago)));
    }
  }
  return { totalPago: totalPago.toNumber(), totalAtrasado: totalAtrasado.toNumber() };
}
