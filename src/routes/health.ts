import { Router, type Request, type Response, type NextFunction } from 'express';
import type { OrderRepository } from '../db/orderRepository.js';

export function createHealthRouter(repository: OrderRepository): Router {
  const router = Router();

  router.get('/health', (_req: Request, res: Response, next: NextFunction) => {
    try {
      const dbHealthy = repository.ping();
      res.status(dbHealthy ? 200 : 503).json({
        status: dbHealthy ? 'ok' : 'degraded',
        database: dbHealthy ? 'connected' : 'disconnected',
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
