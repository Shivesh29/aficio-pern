import http from 'http';
import { createApp } from './app';
import { closeDbPools } from './config/db';
import { env } from './config/env';
import { closeRedis } from './config/redis';
import { closeSocketServer, initSocketServer } from './ws/socket';

const app = createApp();
const server = http.createServer(app);
initSocketServer(server);

server.listen(env.PORT, () => {
  console.log(`[backend] Aficio PERN server listening on port ${env.PORT} (${env.NODE_ENV})`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[backend] Received ${signal}, shutting down gracefully...`);
  closeSocketServer();
  server.close(async () => {
    await Promise.all([closeDbPools(), closeRedis()]);
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
