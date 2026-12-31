import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { UnauthorizedError } from '../domain/errors.js';

/**
 * Constant-time API key comparison to prevent timing side-channel leaks.
 */
export function isValidApiKey(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const providedHash = crypto.createHash('sha256').update(provided).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

export function createApiKeyAuth(expectedApiKey: string) {
  return function requireApiKey(req: Request, _res: Response, next: NextFunction): void {
    const provided = req.header('x-api-key');
    if (!isValidApiKey(provided, expectedApiKey)) {
      next(new UnauthorizedError('Missing or invalid X-API-Key header.'));
      return;
    }
    next();
  };
}
