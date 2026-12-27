import Redis from 'ioredis';
import { env } from './env';

export const redis = env.REDIS_ENABLED
  ? new Redis({
      host: env.REDIS_HOST,
      port: env.REDIS_PORT,
      maxRetriesPerRequest: 2,
      lazyConnect: true,
      enableReadyCheck: true,
    })
  : null;

if (redis) {
  redis.on('error', (err) => {
    console.error('[redis] Connection error:', err.message);
  });
}

export async function checkRedisHealth(): Promise<'up' | 'down' | 'disabled'> {
  if (!redis) return 'disabled';
  try {
    if (redis.status === 'wait') {
      await redis.connect();
    }
    const pong = await redis.ping();
    return pong === 'PONG' ? 'up' : 'down';
  } catch {
    return 'down';
  }
}

export async function closeRedis(): Promise<void> {
  if (!redis) return;
  try {
    await redis.quit();
  } catch {
    redis.disconnect();
  }
}
