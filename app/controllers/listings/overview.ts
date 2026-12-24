import type { Request, Response } from 'express';
import { getCustomRequest } from '../../helpers/getCustomRequest';
import { hasPermission } from '../../helpers/userPermission';
import { positiveId } from '../../utils/positiveId';
import { handleError } from '../../utils/handleError';
import { getListingOverview, type OverviewDomain } from '../../services/listings/overviewService';

export function listingOverviewController(domain: OverviewDomain) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const user = getCustomRequest(req).customData;
      if (!await hasPermission(user, domain === 'lancamentos' ? 3 : 1)) {
        res.status(403).json({ message: 'Sem permissão para visualizar estes indicadores.' });
        return;
      }
      const clienteId = positiveId(req.query.clienteId);
      if (req.query.clienteId != null && req.query.clienteId !== '' && !clienteId) {
        res.status(400).json({ message: 'Cliente inválido.' });
        return;
      }
      res.json(await getListingOverview(domain, user.contaId, clienteId));
    } catch (error) { handleError(res, error); }
  };
}
