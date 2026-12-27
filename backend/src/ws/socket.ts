import http from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { env } from '../config/env';
import { verifyJwtToken } from '../middleware/authMiddleware';

let ioInstance: SocketIOServer | null = null;

function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

function extractSocketToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim()) return authToken.trim();

  const headerAuth = socket.handshake.headers.authorization;
  if (typeof headerAuth === 'string' && headerAuth.startsWith('Bearer ')) {
    const t = headerAuth.slice(7).trim();
    if (t) return t;
  }

  const queryToken = socket.handshake.query?.access_token;
  if (typeof queryToken === 'string' && queryToken.trim()) return queryToken.trim();

  return parseCookieHeader(socket.handshake.headers.cookie, 'aficio_jwt');
}

export function initSocketServer(httpServer: http.Server): SocketIOServer {
  ioInstance = new SocketIOServer(httpServer, {
    path: '/social-ws',
    cors: {
      origin: env.corsOrigins,
      credentials: true,
    },
  });

  ioInstance.use((socket, next) => {
    const token = extractSocketToken(socket);
    if (!token) {
      next(new Error('Unauthorized'));
      return;
    }
    try {
      const ctx = verifyJwtToken(token);
      if (ctx.purpose === '2fa') {
        next(new Error('Invalid token purpose'));
        return;
      }
      socket.data.username = ctx.username;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  ioInstance.on('connection', (socket) => {
    const username = typeof socket.data.username === 'string' ? socket.data.username : '';
    if (username) {
      void socket.join(`user:${username.toLowerCase()}`);
    }
  });

  return ioInstance;
}

export function emitToUser(username: string | null | undefined, event: string, payload: unknown): void {
  if (!ioInstance || !username?.trim()) return;
  ioInstance.to(`user:${username.trim().toLowerCase()}`).emit(event, payload);
}

export function closeSocketServer(): void {
  if (ioInstance) {
    ioInstance.close();
    ioInstance = null;
  }
}
