import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverRecoveryCode, recoveryMessage, recoveryReceipt, resetMailTransport } from '../src/infra/resetMail.ts';

test('el código solo forma parte del mensaje dirigido al buzón', () => {
  const message = recoveryMessage('destino@example.test', '123456', 'rodo@example.test');
  assert.equal(message.to, 'destino@example.test');
  assert.match(message.text, /123456/);
  assert.deepEqual(Object.keys(recoveryReceipt).sort(), ['message', 'ok']);
  assert.equal(resetMailTransport({}), null);
  assert.equal(resetMailTransport({ SMTP_HOST: 'localhost', SMTP_FROM: message.from }).options.requireTLS, true);
  assert.equal(resetMailTransport({ SMTP_HOST: 'localhost', SMTP_FROM: message.from, SMTP_USER: 'mailer' }), null);
  assert.equal(resetMailTransport({ SMTP_HOST: 'localhost', SMTP_FROM: message.from, SMTP_PORT: 'not-a-port' }), null);
});

test('la recuperación reporta cuando el transporte SMTP acepta o rechaza la entrega', async () => {
  let sentMessage;
  const accepted = await deliverRecoveryCode({ sendMail: async message => { sentMessage = message; } }, 'destino@example.test', '654321', 'rodo@example.test');
  assert.equal(accepted, true);
  assert.equal(sentMessage.to, 'destino@example.test');
  assert.match(sentMessage.text, /654321/);

  const rejected = await deliverRecoveryCode({ sendMail: async () => { throw new Error('SMTP unavailable'); } }, 'destino@example.test', '654321', 'rodo@example.test');
  assert.equal(rejected, false);
});
