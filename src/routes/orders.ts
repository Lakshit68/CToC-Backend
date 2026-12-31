import { Router, type Request, type Response, type NextFunction } from 'express';
import type { OrderService } from '../services/orderService.js';
import {
  cancelOrderSchema,
  createOrderSchema,
  idempotencyKeySchema,
  listOrdersQuerySchema,
  orderIdParamSchema,
  updateOrderSchema,
} from '../domain/validation.js';
import { ValidationError } from '../domain/errors.js';

export interface OrdersRouterDeps {
  orderService: OrderService;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  rateLimitWrites: (req: Request, res: Response, next: NextFunction) => void;
}

export function createOrdersRouter({ orderService, requireAuth, rateLimitWrites }: OrdersRouterDeps): Router {
  const router = Router();

  // Create order (protected + rate-limited + optional Idempotency-Key)
  router.post('/', requireAuth, rateLimitWrites, (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawKey = req.header('idempotency-key');
      let idempotencyKey: string | undefined;
      if (rawKey !== undefined) {
        const keyResult = idempotencyKeySchema.safeParse(rawKey);
        if (!keyResult.success) {
          throw new ValidationError(keyResult.error.issues[0]?.message ?? 'Invalid Idempotency-Key header.');
        }
        idempotencyKey = keyResult.data;
      }

      const payload = createOrderSchema.parse(req.body);
      const result = orderService.createOrder(payload, idempotencyKey);

      if (result.replayed) {
        res.setHeader('Idempotency-Replayed', 'true');
      }

      res.status(result.statusCode).json({ data: result.order });
    } catch (err) {
      next(err);
    }
  });

  // List orders (public read, paginated & filterable)
  router.get('/', (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = listOrdersQuerySchema.parse(req.query);
      const result = orderService.listOrders(query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Read single order (public read)
  router.get('/:id', (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = orderIdParamSchema.parse(req.params);
      const order = orderService.getOrderById(id);
      res.status(200).json({ data: order });
    } catch (err) {
      next(err);
    }
  });

  // Update order (protected + rate-limited)
  router.patch('/:id', requireAuth, rateLimitWrites, (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = orderIdParamSchema.parse(req.params);
      const payload = updateOrderSchema.parse(req.body);
      const order = orderService.updateOrder(id, payload);
      res.status(200).json({ data: order });
    } catch (err) {
      next(err);
    }
  });

  // Cancel order (protected + rate-limited)
  router.post('/:id/cancel', requireAuth, rateLimitWrites, (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = orderIdParamSchema.parse(req.params);
      const payload = req.body && Object.keys(req.body).length > 0 ? cancelOrderSchema.parse(req.body) : undefined;
      const order = orderService.cancelOrder(id, payload);
      res.status(200).json({ data: order });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
