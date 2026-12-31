import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import type { AppConfig } from './config.js';
import { createLogger } from './logger.js';
import { createDatabase, type SqliteDatabase } from './db/database.js';
import { OrderRepository } from './db/orderRepository.js';
import { OrderService } from './services/orderService.js';
import { SlidingWindowRateLimiter } from './services/rateLimiter.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createApiKeyAuth } from './middleware/auth.js';
import { createRateLimitMiddleware } from './middleware/rateLimit.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createHealthRouter } from './routes/health.js';
import { createOrdersRouter } from './routes/orders.js';
import { buildOpenApiSpec } from './docs/openapi.js';

export interface AppInstance {
  app: Express;
  db: SqliteDatabase;
  rateLimiter: SlidingWindowRateLimiter;
  orderService: OrderService;
  close: () => void;
}

export function createApp(config: AppConfig): AppInstance {
  const logger = createLogger(config.logLevel);
  const db = createDatabase(config.databasePath);
  const repository = new OrderRepository(db);
  const orderService = new OrderService(repository, {
    idempotencyTtlHours: config.idempotencyTtlHours,
  });
  const rateLimiter = new SlidingWindowRateLimiter(config.rateLimitMaxWrites, config.rateLimitWindowMs);

  const app = express();

  // Respect X-Forwarded-For behind Render/Railway/Fly reverse proxies
  app.set('trust proxy', 1);

  app.use(requestIdMiddleware);

  // Relax CSP slightly only for /docs Swagger UI assets
  app.use(
    helmet({
      contentSecurityPolicy: false,
    }),
  );

  app.use(
    cors({
      origin: config.corsOrigin === '*' ? '*' : config.corsOrigin.split(',').map((o) => o.trim()),
    }),
  );

  app.use(express.json({ limit: '100kb' }));

  if (config.nodeEnv !== 'test') {
    app.use(
      pinoHttp({
        logger,
        genReqId: (req) => (req as express.Request).requestId,
        autoLogging: {
          ignore: (req) => req.url === '/health',
        },
      }),
    );
  }

  // Root summary endpoint
  app.get('/', (_req, res) => {
    res.json({
      name: 'Code To Couture — Order Management API',
      version: '1.0.0',
      docs: '/docs',
      openapi: '/openapi.json',
      health: '/health',
      endpoints: {
        createOrder: 'POST /api/v1/orders',
        listOrders: 'GET /api/v1/orders',
        getOrder: 'GET /api/v1/orders/:id',
        updateOrder: 'PATCH /api/v1/orders/:id',
        cancelOrder: 'POST /api/v1/orders/:id/cancel',
      },
    });
  });

  // OpenAPI & Swagger UI
  app.get('/openapi.json', (req, res) => {
    const protocol = req.protocol;
    const host = req.get('host');
    const serverUrl = host ? `${protocol}://${host}` : '/';
    res.json(buildOpenApiSpec(serverUrl));
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(buildOpenApiSpec('/'), {
    customSiteTitle: 'CTC Order Management API Docs',
  }));

  // Health & API routes
  app.use('/', createHealthRouter(repository));
  app.use(
    '/api/v1/orders',
    createOrdersRouter({
      orderService,
      requireAuth: createApiKeyAuth(config.apiKey),
      rateLimitWrites: createRateLimitMiddleware(rateLimiter),
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return {
    app,
    db,
    rateLimiter,
    orderService,
    close: () => db.close(),
  };
}
