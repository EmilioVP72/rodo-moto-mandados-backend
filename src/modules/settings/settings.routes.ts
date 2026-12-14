import { FastifyInstance } from 'fastify';
import { prisma } from '../../infra/prisma.js';
import { getCache, setCache, invalidateCache } from '../../infra/redis.js';
import { broadcastEvent } from '../../infra/socket.js';
import { requireAdmin, extractUserFromRequest } from '../../middlewares/auth.js';
import { saveImage } from '../uploads/storage.js';
import {
  stripDangerousKeysDeep,
  validateDispatchSettingsPayload,
} from '../../utils/inputSanitizer.js';

export const SETTINGS_CACHE_KEY = 'rodo:settings:general';

export async function getGeneralDispatchSettings(): Promise<Record<string, unknown>> {
  const cached = await getCache<Record<string, unknown>>(SETTINGS_CACHE_KEY);
  if (cached) {
    return cached;
  }
  const row = await prisma.setting.findUnique({ where: { id: 'general' } });
  const payload = (row?.payload || {}) as Record<string, unknown>;
  await setCache(SETTINGS_CACHE_KEY, payload, 120);
  return payload;
}

function sanitizeSettingsForPublic(payload: Record<string, unknown>, _isAdmin: boolean) {
  return stripDangerousKeysDeep({ ...payload });
}

export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/settings', async (request, reply) => {
    const user = extractUserFromRequest(request);
    const isAdmin = user?.role === 'ADMIN';

    const payload = await getGeneralDispatchSettings();
    return reply.send(sanitizeSettingsForPublic(payload, isAdmin));
  });

  app.put('/api/settings', { preHandler: [requireAdmin] }, async (request, reply) => {
    const validated = validateDispatchSettingsPayload(request.body);
    if (!validated.success) {
      return reply.status(400).send({ error: validated.error });
    }

    if (Array.isArray(validated.data.homeCategories)) {
      for (const cat of validated.data.homeCategories) {
        if (typeof cat.imageUrl === 'string' && cat.imageUrl.startsWith('data:image/')) {
          const stored = await saveImage('restaurants', cat.imageUrl).catch(() => null);
          if (stored?.url) {
            cat.imageUrl = stored.url;
          }
        }
      }
    }

    const existing = await prisma.setting.findUnique({ where: { id: 'general' } });
    const prevPayload = stripDangerousKeysDeep(
      { ...((existing?.payload as Record<string, unknown>) || {}) }
    );
    const merged = {
      ...prevPayload,
      ...validated.data,
    };

    await prisma.setting.upsert({
      where: { id: 'general' },
      update: { payload: merged as any },
      create: { id: 'general', payload: merged as any },
    });

    await invalidateCache(SETTINGS_CACHE_KEY);
    // Nunca emitir adminPasscode ni claves prohibidas por Socket.IO público
    broadcastEvent('settings:updated', sanitizeSettingsForPublic(merged, false));
    return reply.send(sanitizeSettingsForPublic(merged, true));
  });
}
