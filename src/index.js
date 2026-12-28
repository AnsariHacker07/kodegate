import { config } from './config.js';
import { buildCore, createHttpServer } from './app.js';

const log = console;

async function main() {
  const core = await buildCore({ log });
  const server = createHttpServer(core, { log });

  server.listen(config.port, config.host, () => {
    log.info(`[kodegate] listening on http://${config.host}:${config.port} (${config.env})`);
    log.info(`[kodegate] provider: ${core.provider.name} · data: ${config.dataDir}`);
    if (!core.admin.get()) {
      log.warn('[kodegate] no admin account yet. Run `npm run admin:create` or set ADMIN_PASSWORD and restart.');
    } else if (core.bootstrap.created) {
      log.info('[kodegate] admin account created from ADMIN_PASSWORD. You can remove that variable now.');
    }
    if (core.provider.init) core.provider.init().catch((err) => log.error(`[kodegate] provider init failed: ${err.message}`));
  });

  const pruneTimer = setInterval(() => {
    try {
      core.db.prune();
      core.db.save();
    } catch (err) {
      log.error('[kodegate] prune failed', err.message);
    }
  }, 5 * 60_000);
  pruneTimer.unref();

  const shutdown = async (signal) => {
    log.info(`[kodegate] ${signal} received, shutting down`);
    server.close();
    if (core.provider.stopAll) {
      try {
        await core.provider.stopAll();
      } catch {
        /* ignore */
      }
    }
    core.db.save();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(`[kodegate] failed to start: ${err.message}`);
  process.exit(1);
});
