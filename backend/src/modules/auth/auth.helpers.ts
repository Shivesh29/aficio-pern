import crypto from 'crypto';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';

const LISTENER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function generateListenerCode(): string {
  let code = 'AF-';
  for (let i = 0; i < 8; i++) {
    if (i === 4) code += '-';
    code += LISTENER_CODE_ALPHABET[crypto.randomInt(LISTENER_CODE_ALPHABET.length)];
  }
  return code;
}

export function resolveListenerCodeCandidates(rawQuery: string): string[] {
  const cleaned = rawQuery.trim();
  const normalized = cleaned.replace(/^[@#]+/, '').trim();
  const alphanumeric = normalized.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

  if (alphanumeric.startsWith('AF') && alphanumeric.length === 10) {
    return [`AF-${alphanumeric.slice(2, 6)}-${alphanumeric.slice(6)}`];
  }
  if (alphanumeric.length === 8) {
    return [`AF-${alphanumeric.slice(0, 4)}-${alphanumeric.slice(4)}`];
  }
  return cleaned ? [cleaned] : [];
}

export function signJwtToken(
  username: string,
  email: string | null | undefined,
  purpose: 'access' | '2fa' = 'access'
): string {
  const payload: Record<string, string> = { purpose };
  if (email && email.trim()) {
    payload.email = email.trim();
  }
  return jwt.sign(payload, env.JWT_SECRET, {
    algorithm: 'HS256',
    subject: username,
    expiresIn: '24h',
  });
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  return typeof proto === 'string' && proto.toLowerCase() === 'https';
}

export function attachJwtCookie(res: Response, token: string, secure: boolean): void {
  res.cookie('aficio_jwt', token, {
    httpOnly: true,
    secure,
    path: '/',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearJwtCookie(res: Response, secure: boolean): void {
  res.cookie('aficio_jwt', '', {
    httpOnly: true,
    secure,
    path: '/',
    sameSite: 'lax',
    maxAge: 0,
  });
}

export async function generateTotpSetup(email: string): Promise<{ secret: string; qrCodeUri: string }> {
  const secret = authenticator.generateSecret();
  const otpauthUrl = authenticator.keyuri(email, 'Aficio', secret);
  const qrCodeUri = await QRCode.toDataURL(otpauthUrl);
  return { secret, qrCodeUri };
}

export function verifyTotpCode(secret: string, code: string): boolean {
  return authenticator.verify({ token: code.trim(), secret });
}

export async function sendVerificationEmail(toEmail: string, token: string): Promise<string> {
  const verificationUrl = `${env.AFICIO_FRONTEND_URL}/verify-email?token=${token}`;

  if (!env.RESEND_API_KEY) {
    console.info(`[email] RESEND_API_KEY not set; local verification link: ${verificationUrl}`);
    return verificationUrl;
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: [toEmail],
        subject: 'Verify your Aficio account',
        html: `<p>Welcome to Aficio!<br/><br/>Please verify your email by clicking the link below:<br/><br/>${verificationUrl}</p>`,
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) {
      const text = await response.text();
      console.error(`[email] Resend failed (${response.status}): ${text}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[email] Failed sending verification email to ${toEmail}: ${msg}`);
  }

  return verificationUrl;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatUtcTimestamp(): string {
  const iso = new Date().toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

function sendTelegramAsync(htmlText: string): void {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;

  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_CHAT_ID,
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(6000),
  })
    .then(async (res) => {
      if (!res.ok) {
        console.warn(`[telegram] HTTP ${res.status}: ${await res.text()}`);
      }
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[telegram] Delivery failed: ${msg}`);
    });
}

export const telegramNotifier = {
  notifyNewUserRegistration(username: string, email: string, method: string, listenerCode?: string | null) {
    const code = listenerCode?.trim() || 'Pending';
    sendTelegramAsync(
      `🚀 <b>New Aficio User Registration!</b>\n\n` +
        `👤 <b>Username:</b> <code>${escapeHtml(username)}</code>\n` +
        `✉️ <b>Email:</b> <code>${escapeHtml(email)}</code>\n` +
        `🔑 <b>Method:</b> ${escapeHtml(method)}\n` +
        `🎧 <b>Listener Code:</b> <code>${escapeHtml(code)}</code>\n` +
        `🕒 <b>Time:</b> ${formatUtcTimestamp()}`
    );
  },

  notifyEmailVerified(username: string, email: string) {
    sendTelegramAsync(
      `✅ <b>Aficio Account Verified!</b>\n\n` +
        `👤 <b>Username:</b> <code>${escapeHtml(username)}</code>\n` +
        `✉️ <b>Email:</b> <code>${escapeHtml(email)}</code>\n` +
        `🕒 <b>Time:</b> ${formatUtcTimestamp()}`
    );
  },

  notifyUserLogin(username: string, email: string, method: string) {
    sendTelegramAsync(
      `🔑 <b>Aficio User Login!</b>\n\n` +
        `👤 <b>Username:</b> <code>${escapeHtml(username)}</code>\n` +
        `✉️ <b>Email:</b> <code>${escapeHtml(email)}</code>\n` +
        `🛡️ <b>Method:</b> ${escapeHtml(method)}\n` +
        `🕒 <b>Time:</b> ${formatUtcTimestamp()}`
    );
  },
};

export interface GoogleTokenPayload {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleTokenPayload> {
  const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken.trim())}`;
  let res: globalThis.Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  } catch {
    throw new AppError(401, 'Failed to verify Google token with Google servers');
  }

  if (!res.ok) {
    throw new AppError(401, 'Invalid or expired Google token');
  }

  const data = (await res.json()) as Record<string, unknown>;
  if (data.error) {
    throw new AppError(401, `Google token verification error: ${String(data.error)}`);
  }

  if (env.GOOGLE_CLIENT_ID && data.aud !== env.GOOGLE_CLIENT_ID) {
    throw new AppError(401, 'Google token audience mismatch');
  }

  const email = typeof data.email === 'string' ? data.email.trim() : '';
  const sub = typeof data.sub === 'string' ? data.sub.trim() : '';
  const emailVerified = data.email_verified === true || String(data.email_verified).toLowerCase() === 'true';

  if (!email || !sub) {
    throw new AppError(401, 'Google token missing required email or subject');
  }
  if (!emailVerified) {
    throw new AppError(401, 'Google account email is not verified');
  }

  return {
    sub,
    email,
    emailVerified,
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : null,
    picture: typeof data.picture === 'string' && data.picture.trim() ? data.picture.trim() : null,
  };
}
