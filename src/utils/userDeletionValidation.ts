export const NON_BLOCKING_ORDER_STATUSES = new Set([
  "concluido",
  "concluído",
  "cancelado",
  "encerrado",
  "finalizado",
]);

export function normalizeServiceOrderStatus(status?: string | null): string {
  return String(status || "").trim().toLowerCase();
}

export function isBlockingServiceOrderStatus(status?: string | null): boolean {
  const normalized = normalizeServiceOrderStatus(status);
  if (!normalized) return true;
  return !NON_BLOCKING_ORDER_STATUSES.has(normalized);
}

export function partitionClientServiceOrders<T extends { id: string; status?: string | null }>(
  orders: T[]
): { activeOrders: T[]; inactiveOrders: T[] } {
  const activeOrders: T[] = [];
  const inactiveOrders: T[] = [];

  for (const order of orders) {
    if (isBlockingServiceOrderStatus(order.status)) {
      activeOrders.push(order);
    } else {
      inactiveOrders.push(order);
    }
  }

  return { activeOrders, inactiveOrders };
}

export function buildUserDeletionBlockedMessage(userName: string, activeOrdersCount: number): string {
  return `Acesso negado: O requisitante "${userName}" possui ${activeOrdersCount} ordem(ns) de serviço vinculada(s) em aberto ou em andamento e não pode ser excluído. Reatribua, conclua ou cancele as ordens antes da remoção.`;
}

export interface UserDeletionIntegrityResult<T extends { id: string; clientId?: string | null; status?: string | null }> {
  canDelete: boolean;
  activeOrders: T[];
  inactiveOrders: T[];
  blockedMessage: string | null;
}

export function checkUserDeletionIntegrity<T extends { id: string; clientId?: string | null; status?: string | null }>(
  userId: string,
  userName: string,
  orders: T[]
): UserDeletionIntegrityResult<T> {
  const linkedOrders = orders.filter((order) => order.clientId === userId);
  const { activeOrders, inactiveOrders } = partitionClientServiceOrders(linkedOrders);
  const canDelete = activeOrders.length === 0;

  return {
    canDelete,
    activeOrders,
    inactiveOrders,
    blockedMessage: canDelete ? null : buildUserDeletionBlockedMessage(userName, activeOrders.length),
  };
}
