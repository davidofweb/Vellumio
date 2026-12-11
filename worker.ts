import 'dotenv/config';
import http from 'node:http';
import type { Request, Response } from 'express';

process.env.VELLUM_WORKER_MODE = 'standalone';

function resolvePort(): number {
  const portFlagIndex = process.argv.indexOf('--port');
  if (portFlagIndex !== -1 && process.argv[portFlagIndex + 1]) {
    const parsed = Number(process.argv[portFlagIndex + 1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return Number(process.env.PORT) || 3000;
}

async function startWorker() {
  const {
    app,
    startTaskScheduler,
    flushTasksToDisk,
    flushChatRunsToDisk,
    flushKeySharesToDisk,
  } = await import('./api/index.ts');

  const PORT = resolvePort();

  app.get('/', (_req: Request, res: Response) => {
    res.json({
      service: 'vellum-worker',
      ok: true,
      mode: 'standalone',
      healthEndpoint: '/api/worker/health',
      tickEndpoint: '/api/worker/tick',
      inboxEndpoint: '/api/inbox',
    });
  });

  startTaskScheduler();

  const httpServer = http.createServer(app);
  httpServer.listen(PORT, '0.0.0.0', () => {
    const dataDir = (process.env.VELLUM_DATA_DIR || '').trim() || 'os.tmpdir() (set VELLUM_DATA_DIR for durable disk persistence)';
    const authProtected = Boolean((process.env.VELLUM_WORKER_TOKEN || '').trim());
    console.log(
      [
        `Vellum always-on worker listening on http://0.0.0.0:${PORT}`,
        `Scheduler active (2s loop)`,
        `Data directory: ${dataDir}`,
        `Worker token auth: ${authProtected ? 'enabled' : 'disabled (open CORS)'}`,
      ].join(' | ')
    );
  });

  let shuttingDown = false;
  const shutdown = async (signalName: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Vellum worker shutting down (${signalName}), flushing active state...`);
    await Promise.allSettled([
      flushTasksToDisk(),
      flushChatRunsToDisk(),
      flushKeySharesToDisk(),
    ]);
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 4000).unref?.();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void startWorker();
