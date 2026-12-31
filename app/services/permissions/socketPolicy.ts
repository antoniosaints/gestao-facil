/** Salas privadas carregam somente os eventos autorizados, nunca o canal geral da conta. */
export const SOCKET_EVENT_GRANTS: Record<string, string[]> = {
  'vendas:updatetable': ['vendas:visualizar'],
  'financeiro:updated': ['financeiro:visualizar'],
  'ourive:ordem-atualizada': ['ourive:visualizar'],
  'whatsapp:instancia:updated': ['whatsapp:visualizar', 'atendimento:visualizar'],
  'whatsapp:conversa:updated': ['atendimento:visualizar'],
  'whatsapp:mensagem:created': ['atendimento:visualizar'],
  'whatsapp:conversa:deleted': ['atendimento:visualizar'],
  'whatsapp:contato:deleted': ['atendimento:visualizar'],
  'restaurante:pedido': ['restaurante:pedidos_visualizar', 'restaurante:pedidos_operar'],
  'restaurante:mesas': ['restaurante:salao_visualizar', 'restaurante:salao_operar', 'restaurante:comandas_operar'],
  'restaurante:kds': ['restaurante:kds_visualizar', 'restaurante:kds_operar'],
  'restaurante:impressao': ['restaurante:impressao_visualizar', 'restaurante:impressao_configurar'],
  'restaurante:entrega-localizacao': ['restaurante:pedidos_visualizar', 'restaurante:pedidos_operar'],
};
export const privateEventRoom = (contaId: number, event: string) => `conta:${contaId}:evento:${event}`;
export function permissionSocketRooms(contaId: number, grants: readonly string[]) {
  return Object.entries(SOCKET_EVENT_GRANTS).filter(([, required]) => required.some(key => grants.includes(key))).map(([event]) => privateEventRoom(contaId, event));
}
