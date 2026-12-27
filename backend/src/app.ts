import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Request, Response } from 'express';
import helmet from 'helmet';
import { checkDbHealth } from './config/db';
import { env } from './config/env';
import { checkRedisHealth } from './config/redis';
import { optionalAuth } from './middleware/authMiddleware';
import { errorHandler } from './middleware/errorHandler';
import { rateLimitMiddleware } from './middleware/rateLimitMiddleware';
import { authRouter } from './modules/auth/auth.routes';
import { catalogRouter } from './modules/catalog/catalog.routes';
import { socialRouter } from './modules/social/social.routes';

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  return env.corsOrigins.some((pattern) => {
    if (pattern === '*') return true;
    if (!pattern.includes('*')) return origin === pattern;
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`).test(origin);
  });
}

export function createApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (isOriginAllowed(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error(`Origin not allowed by CORS: ${origin}`));
      },
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', async (_req: Request, res: Response) => {
    const [postgres, redisStatus] = await Promise.all([checkDbHealth(), checkRedisHealth()]);
    const allDbUp =
      postgres.auth === 'up' && postgres.catalog === 'up' && postgres.social === 'up';
    const redisOk = redisStatus === 'up' || redisStatus === 'disabled';
    const healthy = allDbUp && redisOk;

    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'UP' : 'DEGRADED',
      service: 'aficio-pern-backend',
      postgres,
      redis: redisStatus,
    });
  });

  app.use(rateLimitMiddleware);
  app.use(optionalAuth);
  app.use(authRouter);
  app.use(catalogRouter);
  app.use(socialRouter);

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ status: 404, message: 'Not Found' });
  });

  app.use(errorHandler);

  return app;
}
