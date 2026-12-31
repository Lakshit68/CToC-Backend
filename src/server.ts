import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { createLogger } from './logger.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const { app, close } = createApp(config);

const server = app.listen(config.port, '0.0.0.0', () => {
  logger.info(
    {
      port: config.port,
      env: config.nodeEnv,
      docsUrl: `http://localhost:${config.port}/docs`,
      rateLimit: `${config.rateLimitMaxWrites} writes / ${config.rateLimitWindowMs}ms`,
    },
    'Order Management API started',
  );
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Graceful shutdown initiated');

  server.close((err) => {
    if (err) {
      logger.error({ err }, 'Error closing HTTP server');
      process.exit(1);
    }
    close();
    logger.info('Database closed; exiting cleanly');
    process.exit(0);
  });

  // Force-exit guard
  setTimeout(() => {
    logger.error('Shutdown timed out; forcing exit');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
