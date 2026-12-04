import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeliveryWaitExpired } from '../src/utils/deliveryWaitRules.ts';

test('la espera vence en el límite y no se vuelve a notificar después de marcar el aviso', () => {
  const deadline = '2026-12-04T18:10:00.000Z';
  const deadlineMs = Date.parse(deadline);
  assert.equal(isDeliveryWaitExpired({ arrivalExpiresAt: deadline }, deadlineMs - 1), false);
  assert.equal(isDeliveryWaitExpired({ arrivalExpiresAt: deadline }, deadlineMs), true);
  assert.equal(isDeliveryWaitExpired({ arrivalExpiresAt: deadline, arrivalTimeoutNotifiedAt: deadline }, deadlineMs + 10_000), false);
});

test('una fecha ausente o inválida no dispara un aviso de expiración', () => {
  assert.equal(isDeliveryWaitExpired({}, Date.now()), false);
  assert.equal(isDeliveryWaitExpired({ arrivalExpiresAt: 'no-es-fecha' }, Date.now()), false);
});
