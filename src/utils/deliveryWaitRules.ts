export const DELIVERY_WAIT_TIMEOUT_MESSAGE =
  'Tu repartidor esperó durante los 10 minutos establecidos, pero no fue posible entregarte tu pedido. Debido al tiempo de espera, tuvo que continuar con otras entregas. Lamentamos informarte que ya no será posible realizar una nueva entrega de este pedido. Gracias por tu comprensión.';

export function isDeliveryWaitExpired(
  payload: Record<string, unknown>,
  now = Date.now()
): boolean {
  if (payload.arrivalTimeoutNotifiedAt || typeof payload.arrivalExpiresAt !== 'string') return false;
  const deadline = Date.parse(payload.arrivalExpiresAt);
  return Number.isFinite(deadline) && deadline <= now;
}
