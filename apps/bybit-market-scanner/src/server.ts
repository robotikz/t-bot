import type { FastifyInstance } from 'fastify';
import { createApp, type CreateAppOptions } from './app.js';
import { logger } from './shared/utils/logger.js';

export async function startServer(options: CreateAppOptions = {}): Promise<FastifyInstance> {
  const app = createApp(options);
  const port = options.config?.port ?? 3000;

  await app.listen({ host: '0.0.0.0', port });
  try {
    await app.scannerService.startSignalDetection();
  } catch (error) {
    logger.error('failed to start OKX signal detection', {
      error: error instanceof Error ? error.message : 'unknown error'
    });
  }
  logger.info('scanner server started', { port });

  return app;
}
