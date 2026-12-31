import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_KEY: z.string().min(8, 'API_KEY must be at least 8 characters').optional(),
  DATABASE_PATH: z.string().min(1).default('./data/orders.db'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX_WRITES: z.coerce.number().int().min(1).default(20),
  CORS_ORIGIN: z.string().default('*'),
  IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
});

export interface AppConfig {
  port: number;
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  apiKey: string;
  databasePath: string;
  rateLimitWindowMs: number;
  rateLimitMaxWrites: number;
  corsOrigin: string;
  idempotencyTtlHours: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);

  if (parsed.NODE_ENV === 'production' && !parsed.API_KEY) {
    throw new Error('API_KEY environment variable is required in production');
  }

  return {
    port: parsed.PORT,
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    apiKey: parsed.API_KEY ?? 'dev-api-key-change-me',
    databasePath: parsed.DATABASE_PATH,
    rateLimitWindowMs: parsed.RATE_LIMIT_WINDOW_MS,
    rateLimitMaxWrites: parsed.RATE_LIMIT_MAX_WRITES,
    corsOrigin: parsed.CORS_ORIGIN,
    idempotencyTtlHours: parsed.IDEMPOTENCY_TTL_HOURS,
  };
}
