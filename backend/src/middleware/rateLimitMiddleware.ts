import { NextFunction, Request, Response } from 'express';
import { redis } from '../config/redis';

function resolveClientIp(req: Request): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();

  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }

  const xRealIp = req.headers['x-real-ip'];
  if (typeof xRealIp === 'string' && xRealIp.trim()) return xRealIp.trim();

  return req.ip || req.socket.remoteAddress || 'unknown';
}

function getTierForPath(path: string): { maxRequests: number; windowSeconds: number } {
  if (path.endsWith('/users/register') || path.endsWith('/users/resend-verification')) {
    return { maxRequests: 5, windowSeconds: 600 };
  }
  if (
    path.endsWith('/users/login') ||
    path.endsWith('/users/2fa/verify') ||
    path.endsWith('/users/verify-2fa')
  ) {
    return { maxRequests: 10, windowSeconds: 60 };
  }
  return { maxRequests: 100, windowSeconds: 60 };
}

export async function rateLimitMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!redis) {
    next();
    return;
  }

  const clientIp = resolveClientIp(req);
  const path = req.path;
  const { maxRequests, windowSeconds } = getTierForPath(path);
  const fullKey = `rate-limit:${clientIp}:${path}`;

  try {
    if (redis.status === 'wait') {
      await redis.connect();
    }
    const count = await redis.incr(fullKey);
    if (count === 1) {
      await redis.expire(fullKey, windowSeconds);
    }
    if (count > maxRequests) {
      res.status(429).json({
        status: 429,
        message: 'Rate limit exceeded. Try again later.',
      });
      return;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[ratelimit] Redis unavailable, allowing request: ${message}`);
  }

  next();
}
