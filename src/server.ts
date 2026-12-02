import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createApp } from './app';
import { ConfigError, loadConfig } from './config';
import { createPool, migrate } from './db';
import { log } from './log';
import { bootstrapAdmin } from './auth/bootstrap';

function startWorker(): void {
  const file = path.join(__dirname, 'worker', 'worker.js');
  const w = new Worker(file, { resourceLimits: { maxOldGenerationSizeMb: 1536 } });
  w.on('error', (e) => log('error', 'worker.crashed', 'background worker crashed', { errorName: e.name }));
  w.on('exit', (code) => {
    log('error', 'worker.exited', 'background worker exited, restarting in 5s', { status: code });
    setTimeout(startWorker, 5000).unref();
  });
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.db);
  await migrate(pool);
  await bootstrapAdmin(pool, config.adminInitialPassword);
  startWorker();
  const app = createApp({ pool });
  app.listen(config.port, () => log('info', 'server.started', 'server listening', { count: config.port }));
}

main().catch((e: unknown) => {
  const name = e instanceof ConfigError ? `ConfigError(${e.missing})` : e instanceof Error ? e.name : 'unknown';
  log('fatal', 'server.start_failed', 'server failed to start', { errorName: name });
  process.exit(1);
});
