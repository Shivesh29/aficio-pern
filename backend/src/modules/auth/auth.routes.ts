import { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  extractRequestToken,
  requireAuthMiddleware,
} from '../../middleware/authMiddleware';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { attachJwtCookie, clearJwtCookie, isHttpsRequest } from './auth.helpers';
import { authService } from './auth.service';

const registerSchema = z.object({
  username: z.string().trim().min(3, 'Username must be between 3 and 50 characters').max(50),
  email: z.string().trim().email('Email must be valid'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

const loginSchema = z.object({
  username: z.string().optional(),
  email: z.string().optional(),
  usernameOrEmail: z.string().optional(),
  password: z.string().min(1, 'Password is required'),
});

const googleOAuthSchema = z.object({
  idToken: z.string().min(1, 'Google ID token is required'),
});

const twoFactorCodeSchema = z.object({
  code: z.string().min(1, 'Code is required'),
});

const resendSchema = z.object({
  email: z.string().trim().email('Email must be valid'),
});

const updateSettingsSchema = z.object({
  displayName: z.string().max(100, 'Display name must be 100 characters or less').optional(),
  bio: z.string().max(500, 'Bio must be 500 characters or less').optional(),
  avatarUrl: z.string().max(512, 'Avatar URL must be 512 characters or less').optional(),
  isPrivate: z.boolean().optional(),
});

const updateUsernameSchema = z.object({
  username: z.string().trim().min(3).max(30),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(6, 'New password must be at least 6 characters'),
});

const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Password is required'),
});

export const authRouter = Router();

authRouter.post(
  '/users/register',
  asyncHandler(async (req: Request, res: Response) => {
    const body = registerSchema.parse(req.body);
    const result = await authService.register(body);
    res.json(result);
  })
);

authRouter.post(
  '/users/login',
  asyncHandler(async (req: Request, res: Response) => {
    const body = loginSchema.parse(req.body);
    const identifier =
      body.usernameOrEmail?.trim() || body.email?.trim() || body.username?.trim() || '';
    const result = await authService.login(identifier, body.password);
    if (!result.requires2fa) {
      attachJwtCookie(res, result.token, isHttpsRequest(req));
    }
    res.json(result);
  })
);

authRouter.post(
  '/users/oauth/google',
  asyncHandler(async (req: Request, res: Response) => {
    const body = googleOAuthSchema.parse(req.body);
    const result = await authService.loginWithGoogle(body.idToken);
    if (result.token && !result.requires2fa) {
      attachJwtCookie(res, result.token, isHttpsRequest(req));
    }
    res.json(result);
  })
);

authRouter.post('/users/logout', (req: Request, res: Response) => {
  clearJwtCookie(res, isHttpsRequest(req));
  res.json({ message: 'Logged out successfully' });
});

authRouter.post(
  '/users/2fa/verify',
  asyncHandler(async (req: Request, res: Response) => {
    const body = twoFactorCodeSchema.parse(req.body);
    const token = extractRequestToken(req);
    const result = await authService.verify2faLogin(token, body.code);
    attachJwtCookie(res, result.token, isHttpsRequest(req));
    res.json(result);
  })
);

authRouter.post(
  '/users/2fa/setup',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const result = await authService.setup2fa(req.auth?.username);
    res.json(result);
  })
);

authRouter.post(
  '/users/2fa/enable',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = twoFactorCodeSchema.parse(req.body);
    await authService.enable2fa(req.auth?.username, body.code);
    res.status(200).end();
  })
);

authRouter.post(
  '/users/2fa/disable',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = twoFactorCodeSchema.parse(req.body);
    await authService.disable2fa(req.auth?.username, body.code);
    res.status(200).end();
  })
);

authRouter.get(
  '/users/verify-email',
  asyncHandler(async (req: Request, res: Response) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!token) throw new AppError(400, 'Verification token is required');
    const result = await authService.verifyEmail(token);
    res.json(result);
  })
);

authRouter.post(
  '/users/resend-verification',
  asyncHandler(async (req: Request, res: Response) => {
    const body = resendSchema.parse(req.body);
    const result = await authService.resendVerification(body.email);
    res.json(result);
  })
);

authRouter.get(
  '/users/me',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const me = await authService.getMe(req.auth?.username);
    res.json(me);
  })
);

authRouter.get(
  '/users/search',
  asyncHandler(async (req: Request, res: Response) => {
    const query = typeof req.query.query === 'string' ? req.query.query : undefined;
    const users = await authService.searchUsers(query);
    res.json(users);
  })
);

authRouter.get(
  '/users/settings',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const settings = await authService.getSettings(req.auth?.username);
    res.json(settings);
  })
);

authRouter.put(
  '/users/settings',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = updateSettingsSchema.parse(req.body);
    const settings = await authService.updateSettings(req.auth?.username, body);
    res.json(settings);
  })
);

authRouter.put(
  '/users/settings/username',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = updateUsernameSchema.parse(req.body);
    const result = await authService.updateUsername(req.auth?.username, body.username);
    attachJwtCookie(res, result.token, isHttpsRequest(req));
    res.json(result);
  })
);

authRouter.put(
  '/users/settings/password',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = changePasswordSchema.parse(req.body);
    const result = await authService.changePassword(
      req.auth?.username,
      body.currentPassword,
      body.newPassword
    );
    res.json(result);
  })
);

authRouter.delete(
  '/users/account',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = deleteAccountSchema.parse(req.body);
    await authService.deleteAccount(req.auth?.username, body.password);
    clearJwtCookie(res, isHttpsRequest(req));
    res.status(204).end();
  })
);

authRouter.get('/users/api-key', (_req: Request, res: Response) => {
  res.json({ hasCloudKey: false, storagePreference: 'NONE', maskedKey: null });
});

authRouter.put('/users/api-key', (_req: Request, res: Response) => {
  res.json({ hasCloudKey: false, storagePreference: 'NONE', maskedKey: null });
});

authRouter.delete('/users/api-key', (_req: Request, res: Response) => {
  res.json({ hasCloudKey: false, storagePreference: 'NONE', maskedKey: null });
});

authRouter.get('/users/internal/:username/youtube-api-key', (req: Request, res: Response) => {
  res.json({ username: req.params.username, apiKey: null });
});

authRouter.get(
  '/users/id/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(404, 'User not found');
    const summary = await authService.findSummaryById(id);
    res.json(summary);
  })
);

authRouter.get(
  '/users/:username/privacy',
  asyncHandler(async (req: Request, res: Response) => {
    const privacy = await authService.getPrivacy(req.params.username);
    res.json(privacy);
  })
);

// Dynamic wildcard route MUST stay after all static /users/* routes
authRouter.get(
  '/users/:identifier',
  asyncHandler(async (req: Request, res: Response) => {
    const internalHeader = req.headers['x-internal-service'];
    const profile = await authService.getProfile(
      req.params.identifier,
      req.auth?.username,
      typeof internalHeader === 'string' ? internalHeader : undefined
    );
    res.json(profile);
  })
);
