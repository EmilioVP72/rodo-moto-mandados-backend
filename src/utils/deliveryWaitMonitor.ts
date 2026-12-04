import { prisma } from '../infra/prisma.js';
import { emitOrderEvent } from '../infra/socket.js';
import { mapOrderRowToPayload } from '../modules/orders/orders.routes.js';
import { DELIVERY_WAIT_TIMEOUT_MESSAGE, isDeliveryWaitExpired } from './deliveryWaitRules.js';

export async function publishExpiredDeliveryWaitNotices(now = new Date()): Promise<number> {
  const nowIso = now.toISOString();
  const candidates = await prisma.$queryRaw<Array<{ id: string; payload: Record<string, unknown> | null }>>`
    SELECT id, payload
      FROM orders
     WHERE status = 'afuera_del_domicilio'
       AND payload->>'arrivalExpiresAt' <= ${nowIso}
       AND payload->>'arrivalTimeoutNotifiedAt' IS NULL
     ORDER BY payload->>'arrivalExpiresAt' ASC
     LIMIT 100
  `;

  let published = 0;
  const notifiedAt = nowIso;
  for (const candidate of candidates) {
    const payload = (candidate.payload || {}) as Record<string, unknown>;
    if (!isDeliveryWaitExpired(payload, now.getTime())) continue;

    // Merge at the database so a concurrent GPS payload update cannot be lost.
    const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE orders
         SET payload = COALESCE(payload, '{}'::jsonb) || ${JSON.stringify({
           arrivalTimeoutNotifiedAt: notifiedAt,
           updatedAt: notifiedAt,
         })}::jsonb,
             "updatedAt" = ${now}
       WHERE id = ${candidate.id}
         AND status = 'afuera_del_domicilio'
         AND payload->>'arrivalTimeoutNotifiedAt' IS NULL
         AND payload->>'arrivalExpiresAt' = ${String(payload.arrivalExpiresAt)}
       RETURNING id
    `;
    if (!claimed.length) continue;

    const row = await prisma.order.findUnique({
      where: { id: candidate.id },
      include: { items: true, statusHistory: { orderBy: { createdAt: 'desc' }, take: 10 } },
    });
    if (!row) continue;

    const order = mapOrderRowToPayload(row);
    emitOrderEvent('orders:updated', order);
    emitOrderEvent('order:arrival-timeout', {
      id: order.id,
      folio: order.folio,
      customerId: order.customerId,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      arrivalTimeoutNotifiedAt: notifiedAt,
      message: DELIVERY_WAIT_TIMEOUT_MESSAGE,
    });
    published++;
  }
  return published;
}

export function startDeliveryWaitMonitor(): () => void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await publishExpiredDeliveryWaitNotices();
    } catch (error) {
      console.error('[Entrega] No se pudieron procesar los avisos por espera agotada.', error);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void run(), 5000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
