import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { redis } from '../../config/redis';
import { AppError } from '../../middleware/errorHandler';
import { verifyJwtToken } from '../../middleware/authMiddleware';
import {
  generateListenerCode,
  generateTotpSetup,
  resolveListenerCodeCandidates,
  sendVerificationEmail,
  signJwtToken,
  telegramNotifier,
  verifyGoogleIdToken,
  verifyTotpCode,
} from './auth.helpers';
import { authRepository, UserRow } from './auth.repository';

function toProfileResponse(user: UserRow, listenerCode: string | null) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    bio: user.bio,
    avatarUrl: user.avatar_url,
    isPrivate: user.is_private,
    listenerCode,
  };
}

function toSettingsResponse(user: UserRow) {
  return {
    username: user.username,
    email: user.email,
    displayName: user.display_name,
    bio: user.bio,
    avatarUrl: user.avatar_url,
    isPrivate: user.is_private,
    twoFactorEnabled: user.two_factor_enabled,
    listenerCode: user.listener_code,
  };
}

async function generateUniqueUsername(name: string | null, email: string): Promise<string> {
  const rawBase = name?.trim() || email.split('@')[0];
  let base = rawBase.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  if (!base) base = 'aficionado';
  if (base.length > 20) base = base.slice(0, 20);

  let candidate = base;
  while (await authRepository.existsByUsername(candidate)) {
    const suffix = 1000 + crypto.randomInt(9000);
    candidate = `${base}${suffix}`;
  }
  return candidate;
}

async function findByListenerCode(rawIdentifier: string): Promise<UserRow | null> {
  const candidates = resolveListenerCodeCandidates(rawIdentifier);
  for (const code of candidates) {
    const user = await authRepository.findByListenerCodeIgnoreCase(code);
    if (user && user.enabled) return user;
  }
  return null;
}

async function requireUserByUsername(username: string | undefined): Promise<UserRow> {
  if (!username) throw new AppError(401, 'Not authenticated');
  const user = await authRepository.findByUsername(username);
  if (!user) throw new AppError(401, 'User not found');
  return user;
}

export const authService = {
  async register(input: { username: string; email: string; password: string }) {
    if (await authRepository.existsByUsername(input.username)) {
      throw new AppError(409, 'Username is already in use');
    }
    if (await authRepository.existsByEmail(input.email)) {
      throw new AppError(409, 'Email is already in use');
    }

    const passwordHash = await bcrypt.hash(input.password, 10);
    const verificationToken = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const saved = await authRepository.createUser({
      username: input.username,
      email: input.email,
      passwordHash,
      enabled: false,
      emailVerified: false,
      verificationToken,
      verificationTokenExpiresAt: expiresAt,
      authProvider: 'LOCAL',
      listenerCode: generateListenerCode(),
    });

    await sendVerificationEmail(saved.email, verificationToken);
    telegramNotifier.notifyNewUserRegistration(
      saved.username,
      saved.email,
      'Email / Password',
      saved.listener_code
    );

    return {
      id: saved.id,
      username: saved.username,
      email: saved.email,
      verificationUrl: null,
    };
  },

  async findSummaryById(id: number) {
    const user = await authRepository.findById(id);
    if (!user) throw new AppError(404, 'User not found');
    return {
      id: user.id,
      username: user.username,
      isPrivate: user.is_private,
      listenerCode: user.listener_code,
    };
  },

  async login(identifier: string, password: string) {
    if (!identifier.trim()) {
      throw new AppError(400, 'Username or email is required');
    }

    const user = await authRepository.findByLoginIdentifier(identifier.trim());
    if (!user) {
      throw new AppError(401, 'Invalid username or password');
    }

    if (!user.email_verified) {
      const token = crypto.randomUUID();
      await authRepository.setVerificationToken(
        user.id,
        token,
        new Date(Date.now() + 24 * 60 * 60 * 1000)
      );
      await sendVerificationEmail(user.email, token);
      throw new AppError(
        401,
        'Please verify your email before logging in. A new verification link has been sent to your inbox.'
      );
    }

    if (!user.password_hash || !(await bcrypt.compare(password, user.password_hash))) {
      throw new AppError(401, 'Invalid username or password');
    }

    if (user.two_factor_enabled) {
      const tempToken = signJwtToken(user.username, user.email, '2fa');
      return { token: tempToken, requires2fa: true };
    }

    telegramNotifier.notifyUserLogin(user.username, user.email, 'Password');
    const token = signJwtToken(user.username, user.email, 'access');
    return { token, requires2fa: false };
  },

  async loginWithGoogle(idToken: string) {
    if (!idToken.trim()) {
      throw new AppError(400, 'Google ID token is required');
    }

    const googleUser = await verifyGoogleIdToken(idToken);
    let user = await authRepository.findByGoogleId(googleUser.sub);

    if (!user) {
      const existingByEmail = await authRepository.findByEmailIgnoreCase(googleUser.email);
      if (existingByEmail) {
        user = await authRepository.linkGoogleAccount(
          existingByEmail.id,
          googleUser.sub,
          googleUser.picture
        );
      }
    }

    if (!user) {
      const username = await generateUniqueUsername(googleUser.name, googleUser.email);
      user = await authRepository.createUser({
        username,
        email: googleUser.email,
        passwordHash: null,
        enabled: true,
        emailVerified: true,
        verificationToken: null,
        verificationTokenExpiresAt: null,
        authProvider: 'GOOGLE',
        googleId: googleUser.sub,
        displayName: googleUser.name,
        avatarUrl: googleUser.picture,
        listenerCode: generateListenerCode(),
      });
      telegramNotifier.notifyNewUserRegistration(
        user.username,
        user.email,
        'Google OAuth',
        user.listener_code
      );
    } else {
      telegramNotifier.notifyUserLogin(user.username, user.email, 'Google OAuth');
    }

    if (user.two_factor_enabled) {
      const tempToken = signJwtToken(user.username, user.email, '2fa');
      return { token: tempToken, requires2fa: true };
    }

    const token = signJwtToken(user.username, user.email, 'access');
    return { token, requires2fa: false };
  },

  async verify2faLogin(token: string | null, code: string) {
    if (!token) throw new AppError(401, 'Missing token');

    let ctx;
    try {
      ctx = verifyJwtToken(token);
    } catch {
      throw new AppError(401, 'Invalid token or code');
    }
    if (ctx.purpose !== '2fa') {
      throw new AppError(401, 'Invalid token purpose');
    }

    const user = await authRepository.findByUsername(ctx.username);
    if (!user) throw new AppError(401, 'User not found');
    if (!user.two_factor_enabled || !user.secret_2fa) {
      throw new AppError(400, '2FA is not enabled for this user');
    }
    if (!verifyTotpCode(user.secret_2fa, code)) {
      throw new AppError(401, 'Invalid 2FA code');
    }

    const accessToken = signJwtToken(user.username, user.email, 'access');
    return { token: accessToken, requires2fa: false };
  },

  async setup2fa(username: string | undefined) {
    const user = await requireUserByUsername(username);
    const { secret, qrCodeUri } = await generateTotpSetup(user.email);
    await authRepository.setTwoFactorSecret(user.id, secret);
    return { secret, qrCodeUri };
  },

  async enable2fa(username: string | undefined, code: string) {
    const user = await requireUserByUsername(username);
    if (!user.secret_2fa) throw new AppError(400, '2FA not set up');
    if (!verifyTotpCode(user.secret_2fa, code)) throw new AppError(401, 'Invalid 2FA code');
    await authRepository.setTwoFactorEnabled(user.id, true);
  },

  async disable2fa(username: string | undefined, code: string) {
    const user = await requireUserByUsername(username);
    if (!user.two_factor_enabled || !user.secret_2fa) {
      throw new AppError(400, '2FA is already disabled');
    }
    if (!verifyTotpCode(user.secret_2fa, code)) throw new AppError(401, 'Invalid 2FA code');
    await authRepository.setTwoFactorEnabled(user.id, false, true);
  },

  async verifyEmail(token: string) {
    const user = await authRepository.findByVerificationToken(token);
    if (!user) throw new AppError(400, 'Invalid verification token');
    if (user.verification_token_expires_at && user.verification_token_expires_at < new Date()) {
      throw new AppError(400, 'Verification token has expired');
    }

    await authRepository.markEmailVerified(user.id);
    telegramNotifier.notifyEmailVerified(user.username, user.email);
    return { success: true, message: 'Email successfully verified.' };
  },

  async resendVerification(email: string) {
    const user = await authRepository.findByEmail(email);
    if (!user) throw new AppError(404, 'No account found with this email address');
    if (user.email_verified) {
      return { success: true, message: 'Email is already verified. You can log in.' };
    }

    const token = crypto.randomUUID();
    await authRepository.setVerificationToken(
      user.id,
      token,
      new Date(Date.now() + 24 * 60 * 60 * 1000)
    );
    await sendVerificationEmail(user.email, token);
    return { success: true, message: 'Verification email sent. Please check your inbox.' };
  },

  async getMe(username: string | undefined) {
    const user = await requireUserByUsername(username);
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.display_name,
      bio: user.bio,
      avatarUrl: user.avatar_url,
      isPrivate: user.is_private,
      twoFactorEnabled: user.two_factor_enabled,
      listenerCode: user.listener_code,
    };
  },

  async searchUsers(rawQuery?: string) {
    if (!rawQuery || !rawQuery.trim()) return [];
    const normalized = rawQuery.trim().replace(/^[@#]+/, '').trim();
    if (!normalized) return [];

    const byCode = await findByListenerCode(rawQuery);
    if (byCode) {
      return [toProfileResponse(byCode, byCode.listener_code)];
    }

    const publicUsers = await authRepository.searchPublicUsers(normalized);
    return publicUsers.map((u) => toProfileResponse(u, null));
  },

  async getProfile(
    identifier: string,
    viewerUsername?: string,
    internalServiceHeader?: string
  ) {
    if (!identifier.trim()) throw new AppError(404, 'User not found');

    let user = await findByListenerCode(identifier);
    const accessedByCode = Boolean(user);

    if (!user) {
      const normalized = identifier.trim().replace(/^[@#]+/, '').trim();
      user = await authRepository.findByUsernameIgnoreCase(normalized);
      if (!user) throw new AppError(404, 'User not found');

      if (user.is_private) {
        const isSelf = Boolean(
          viewerUsername && user.username.toLowerCase() === viewerUsername.toLowerCase()
        );
        const isInternal = Boolean(internalServiceHeader?.trim());
        if (!isSelf && !isInternal) {
          throw new AppError(404, 'User not found');
        }
      }
    }

    const isSelf = Boolean(
      viewerUsername && user.username.toLowerCase() === viewerUsername.toLowerCase()
    );
    return toProfileResponse(user, accessedByCode || isSelf ? user.listener_code : null);
  },

  async getPrivacy(username: string) {
    const user = await authRepository.findByUsernameIgnoreCase(username);
    if (!user) throw new AppError(404, 'User not found');
    return { isPrivate: user.is_private };
  },

  async getSettings(username: string | undefined) {
    const user = await requireUserByUsername(username);
    return toSettingsResponse(user);
  },

  async updateSettings(
    username: string | undefined,
    body: { displayName?: string; bio?: string; avatarUrl?: string; isPrivate?: boolean }
  ) {
    const user = await requireUserByUsername(username);
    const updated = await authRepository.updateSettings(user.id, {
      displayName: body.displayName === undefined ? undefined : body.displayName.trim() || null,
      bio: body.bio === undefined ? undefined : body.bio.trim() || null,
      avatarUrl: body.avatarUrl === undefined ? undefined : body.avatarUrl.trim() || null,
      isPrivate: body.isPrivate,
    });
    return toSettingsResponse(updated);
  },

  async updateUsername(currentUsername: string | undefined, rawNewUsername: string) {
    const user = await requireUserByUsername(currentUsername);
    const oldUsername = user.username;
    const newUsername = rawNewUsername.trim();

    if (!/^[a-zA-Z0-9_-]{3,30}$/.test(newUsername)) {
      throw new AppError(
        400,
        'Username must be 3-30 characters and contain only letters, numbers, underscores, or hyphens'
      );
    }

    if (newUsername === oldUsername) {
      return {
        username: user.username,
        token: signJwtToken(user.username, user.email, 'access'),
        message: 'Username unchanged.',
      };
    }

    if (
      newUsername.toLowerCase() !== oldUsername.toLowerCase() &&
      (await authRepository.existsByUsername(newUsername))
    ) {
      throw new AppError(409, `Username @${newUsername} is already taken`);
    }

    const saved = await authRepository.updateUsername(user.id, newUsername);
    if (redis) {
      try {
        await redis.del(`aficio:user_key:${oldUsername}`);
      } catch {
        // non-fatal cache eviction
      }
    }

    return {
      username: saved.username,
      token: signJwtToken(saved.username, saved.email, 'access'),
      message: 'Username updated successfully!',
    };
  },

  async changePassword(
    username: string | undefined,
    currentPassword: string,
    newPassword: string
  ) {
    const user = await requireUserByUsername(username);
    if (!user.password_hash || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      throw new AppError(400, 'Current password is incorrect');
    }
    const newHash = await bcrypt.hash(newPassword, 10);
    await authRepository.updatePasswordHash(user.id, newHash);
    return { success: true, message: 'Password updated successfully.' };
  },

  async deleteAccount(username: string | undefined, password: string) {
    const user = await requireUserByUsername(username);
    if (!user.password_hash || !(await bcrypt.compare(password, user.password_hash))) {
      throw new AppError(400, 'Incorrect password');
    }
    await authRepository.deleteUser(user.id);
  },
};
