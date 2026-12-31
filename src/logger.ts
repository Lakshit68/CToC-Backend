import pino from 'pino';

export function createLogger(level: string = 'info') {
  return pino({
    level,
    base: { service: 'ctc-order-management-api' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: ['req.headers["x-api-key"]', 'req.headers.authorization'],
      censor: '[REDACTED]',
    },
  });
}

export type Logger = ReturnType<typeof createLogger>;
