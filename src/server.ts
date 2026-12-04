import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fs from 'fs/promises';
import path from 'path';
import { env } from './config/env.js';
import { connectDatabase, prisma } from './infra/prisma.js';
import { getRedisClient, invalidateCache } from './infra/redis.js';
import { initSocketServer } from './infra/socket.js';
import { runInitialDatabaseSeed } from './utils/seed.js';
import { startDeliveryWaitMonitor } from './utils/deliveryWaitMonitor.js';
import { requireAdmin } from './middlewares/auth.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { catalogRoutes } from './modules/catalog/catalog.routes.js';
import { ordersRoutes } from './modules/orders/orders.routes.js';
import { settingsRoutes } from './modules/settings/settings.routes.js';
import { notificationsRoutes } from './modules/notifications/notifications.routes.js';
import { routingRoutes } from './modules/routing/routing.routes.js';
import { uploadsRoutes } from './modules/uploads/uploads.routes.js';
import { ridersRoutes } from './modules/riders/riders.routes.js';
import {
  validateDispatchSettingsPayload,
  validateRestaurantPayload,
} from './utils/inputSanitizer.js';

async function bootstrap() {
  const app = Fastify({
    logger: env.NODE_ENV === 'development',
    // Solo confiar en cabeceras X-Forwarded-For provenientes del reverse proxy local / red interna Docker
    trustProxy: ['127.0.0.1', '::1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
    bodyLimit: 8 * 1024 * 1024, // 8 MB para permitir imágenes de evidencia o catálogos
  });

  // 1. Plugins de Seguridad y Red
  await app.register(cors, {
    origin:
      env.CORS_ORIGIN === '*'
        ? true
        : env.CORS_ORIGIN.split(',')
            .map((o) => o.trim())
            .filter(Boolean),
    credentials: true,
  });

  await app.register(helmet, {
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        frameAncestors: ["'self'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
  });

  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
  });

  // 2. Directorio persistente de archivos subidos (/uploads)
  const uploadsRoot = path.resolve(env.UPLOADS_DIR, 'restaurants');
  await fs.mkdir(uploadsRoot, { recursive: true });

  await app.register(fastifyStatic, {
    root: uploadsRoot,
    prefix: '/uploads/restaurants/',
  });

  // 3. Healthcheck y Diagnóstico de Infraestructura
  app.get('/api/health', async () => {
    let dbOk = false;
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbOk = true;
    } catch {}
    const redis = getRedisClient();

    return {
      status: dbOk ? 'healthy' : 'degraded',
      service: 'rodo-moto-mandados-api',
      timestamp: new Date().toISOString(),
      database: dbOk ? 'connected' : 'disconnected',
      redis: redis ? 'connected' : 'fallback-mode',
    };
  });

  // 4. Endpoint administrativo de sincronización inicial de catálogo y configuración semilla
  app.post('/api/seed', { preHandler: [requireAdmin] }, async (request, reply) => {
    const body = request.body as {
      restaurants?: any[];
      settings?: Record<string, unknown>;
    };

    let seededRestaurants = 0;
    const existingSettings = await prisma.setting.findUnique({ where: { id: 'general' } });
    const currentRestCount = await prisma.restaurant.count();

    // Solo sembrar el catálogo inicial una única vez cuando la BD está completamente virgen
    if (!existingSettings && currentRestCount === 0 && Array.isArray(body?.restaurants) && body.restaurants.length > 0) {
      for (const r of body.restaurants) {
        if (!r?.id || !r?.name) continue;
        const validatedRest = validateRestaurantPayload(r);
        if (!validatedRest.success) continue;
        const cleanR = { ...validatedRest.data, id: String(r.id) };
        await prisma.restaurant.upsert({
          where: { id: String(r.id) },
          update: {},
          create: {
            id: String(r.id),
            name: cleanR.name,
            establishmentType: cleanR.establishmentType,
            category: cleanR.category,
            deliveryFee: cleanR.deliveryFee,
            commissionRate: cleanR.commissionRate,
            isActive: cleanR.isActive,
            isOpen: cleanR.isOpen,
            payload: cleanR as any,
          },
        });
        seededRestaurants++;
      }
      await invalidateCache('rodo:catalog:restaurants');
    }

    if (!existingSettings && body?.settings && typeof body.settings === 'object') {
      const validatedSettings = validateDispatchSettingsPayload(body.settings);
      if (validatedSettings.success) {
        await prisma.setting.create({
          data: {
            id: 'general',
            payload: validatedSettings.data as any,
          },
        });
        await invalidateCache('rodo:settings:general');
      }
    }

    return reply.send({
      ok: true,
      seededRestaurants,
      totalRestaurants: currentRestCount + seededRestaurants,
    });
  });

  // 5. Registrar módulos de rutas de dominio
  await app.register(authRoutes);
  await app.register(catalogRoutes);
  await app.register(ordersRoutes);
  await app.register(settingsRoutes);
  await app.register(notificationsRoutes);
  await app.register(routingRoutes);
  await app.register(uploadsRoutes);
  await app.register(ridersRoutes);

  // 6. Conectar PostgreSQL, Redis y ejecutar seed inicial
  await connectDatabase();
  getRedisClient();
  await runInitialDatabaseSeed();

  // 7. Iniciar servidor HTTP y adjuntar bus Socket.IO en tiempo real
  let stopDeliveryWaitMonitor = () => {};
  app.addHook('onClose', async () => stopDeliveryWaitMonitor());
  await app.listen({ port: env.PORT, host: env.HOST });
  initSocketServer(app.server);
  stopDeliveryWaitMonitor = startDeliveryWaitMonitor();

  console.log(`🚀 [RODO API] Listening on http://${env.HOST}:${env.PORT}`);
}

bootstrap().catch((err) => {
  console.error('[Fatal] Failed to start RODO API server:', err);
  process.exit(1);
});
