import { createDaemonServer } from './server.js';

const port = Number(process.env.WEAGENT_PORT || 4789);
const host = process.env.WEAGENT_HOST || '127.0.0.1';

async function main() {
  const daemon = await createDaemonServer();
  const address = await daemon.start(port, host);
  console.log(`[weagent-daemon] listening on ${address} (dataDir=${daemon.ctx.dataDir})`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[weagent-daemon] received ${signal}, cleaning up...`);
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[weagent-daemon] fatal error:', err);
  process.exit(1);
});
