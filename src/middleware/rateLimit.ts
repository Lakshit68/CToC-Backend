import type { Request, Response, NextFunction } from 'express';
import { RateLimitError } from '../domain/errors.js';
import type { SlidingWindowRateLimiter } from '../services/rateLimiter.js';

export function createRateLimitMiddleware(limiter: SlidingWindowRateLimiter) {
  return function rateLimitWrites(req: Request, res: Response, next: NextFunction): void {
    const apiKey = req.header('x-api-key') ?? 'anonymous';
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const bucketKey = `${ip}:${apiKey.slice(0, 8)}`;

    const result = limiter.consume(bucketKey);

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAtMs / 1000)));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      next(new RateLimitError(result.retryAfterSeconds));
      return;
    }

    next();
  };
}
