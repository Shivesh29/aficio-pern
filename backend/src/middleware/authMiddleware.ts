import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { AppError } from './errorHandler';

export interface AuthContext {
  username: string;
  email?: string;
  purpose: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function extractRequestToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookieToken = req.cookies?.aficio_jwt;
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return null;
}

export function verifyJwtToken(token: string): AuthContext {
  const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
  if (typeof payload === 'string' || !payload.sub) {
    throw new AppError(401, 'Invalid token');
  }
  return {
    username: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    purpose: typeof payload.purpose === 'string' ? payload.purpose : 'access',
  };
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extractRequestToken(req);
  if (!token) {
    next();
    return;
  }
  try {
    const ctx = verifyJwtToken(token);
    if (ctx.purpose !== '2fa') {
      req.auth = ctx;
    }
  } catch {
    req.auth = undefined;
  }
  next();
}

export function requireAuthMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth || !req.auth.username) {
    next(new AppError(401, 'Not authenticated'));
    return;
  }
  next();
}
