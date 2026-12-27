import { authPool } from '../../config/db';

export interface UserRow {
  id: number;
  username: string;
  email: string;
  password_hash: string | null;
  enabled: boolean;
  email_verified: boolean;
  verification_token: string | null;
  verification_token_expires_at: Date | null;
  two_factor_enabled: boolean;
  secret_2fa: string | null;
  display_name: string | null;
  bio: string | null;
  avatar_url: string | null;
  is_private: boolean;
  encrypted_youtube_api_key: string | null;
  api_key_storage_preference: string | null;
  auth_provider: string | null;
  google_id: string | null;
  listener_code: string;
}

const USER_COLUMNS = `
  id, username, email, password_hash, enabled, email_verified,
  verification_token, verification_token_expires_at,
  two_factor_enabled, secret_2fa, display_name, bio, avatar_url,
  is_private, encrypted_youtube_api_key, api_key_storage_preference,
  auth_provider, google_id, listener_code
`;

function mapRow(row: UserRow): UserRow {
  return { ...row, id: Number(row.id) };
}

export const authRepository = {
  async existsByUsername(username: string): Promise<boolean> {
    const { rowCount } = await authPool.query(
      'SELECT 1 FROM app_user WHERE username = $1 LIMIT 1',
      [username]
    );
    return (rowCount ?? 0) > 0;
  },

  async existsByEmail(email: string): Promise<boolean> {
    const { rowCount } = await authPool.query(
      'SELECT 1 FROM app_user WHERE email = $1 LIMIT 1',
      [email]
    );
    return (rowCount ?? 0) > 0;
  },

  async findById(id: number): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE id = $1 LIMIT 1`,
      [id]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByUsername(username: string): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE username = $1 LIMIT 1`,
      [username]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByUsernameIgnoreCase(username: string): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE LOWER(username) = LOWER($1) LIMIT 1`,
      [username]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByEmail(email: string): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE email = $1 LIMIT 1`,
      [email]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByEmailIgnoreCase(email: string): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [email]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByVerificationToken(token: string): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE verification_token = $1 LIMIT 1`,
      [token]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByGoogleId(googleId: string): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE google_id = $1 LIMIT 1`,
      [googleId]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByListenerCodeIgnoreCase(code: string): Promise<UserRow | null> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM app_user WHERE LOWER(listener_code) = LOWER($1) LIMIT 1`,
      [code]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  },

  async findByLoginIdentifier(identifier: string): Promise<UserRow | null> {
    const exact = await this.findByUsername(identifier);
    if (exact) return exact;
    const byUsernameCi = await this.findByUsernameIgnoreCase(identifier);
    if (byUsernameCi) return byUsernameCi;
    return this.findByEmailIgnoreCase(identifier);
  },

  async createUser(params: {
    username: string;
    email: string;
    passwordHash: string | null;
    enabled: boolean;
    emailVerified: boolean;
    verificationToken: string | null;
    verificationTokenExpiresAt: Date | null;
    authProvider: string;
    googleId?: string | null;
    displayName?: string | null;
    avatarUrl?: string | null;
    listenerCode: string;
  }): Promise<UserRow> {
    const { rows } = await authPool.query<UserRow>(
      `INSERT INTO app_user (
        username, email, password_hash, enabled, email_verified,
        verification_token, verification_token_expires_at,
        auth_provider, google_id, display_name, avatar_url, listener_code
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING ${USER_COLUMNS}`,
      [
        params.username,
        params.email,
        params.passwordHash,
        params.enabled,
        params.emailVerified,
        params.verificationToken,
        params.verificationTokenExpiresAt,
        params.authProvider,
        params.googleId ?? null,
        params.displayName ?? null,
        params.avatarUrl ?? null,
        params.listenerCode,
      ]
    );
    return mapRow(rows[0]);
  },

  async setVerificationToken(userId: number, token: string, expiresAt: Date): Promise<void> {
    await authPool.query(
      'UPDATE app_user SET verification_token = $1, verification_token_expires_at = $2 WHERE id = $3',
      [token, expiresAt, userId]
    );
  },

  async markEmailVerified(userId: number): Promise<void> {
    await authPool.query(
      `UPDATE app_user
       SET email_verified = true, enabled = true,
           verification_token = NULL, verification_token_expires_at = NULL
       WHERE id = $1`,
      [userId]
    );
  },

  async linkGoogleAccount(userId: number, googleId: string, avatarUrl: string | null): Promise<UserRow> {
    const { rows } = await authPool.query<UserRow>(
      `UPDATE app_user
       SET google_id = $1,
           email_verified = true,
           avatar_url = COALESCE(avatar_url, $2)
       WHERE id = $3
       RETURNING ${USER_COLUMNS}`,
      [googleId, avatarUrl, userId]
    );
    return mapRow(rows[0]);
  },

  async setTwoFactorSecret(userId: number, secret: string): Promise<void> {
    await authPool.query('UPDATE app_user SET secret_2fa = $1 WHERE id = $2', [secret, userId]);
  },

  async setTwoFactorEnabled(userId: number, enabled: boolean, clearSecret = false): Promise<void> {
    if (clearSecret) {
      await authPool.query(
        'UPDATE app_user SET two_factor_enabled = $1, secret_2fa = NULL WHERE id = $2',
        [enabled, userId]
      );
      return;
    }
    await authPool.query('UPDATE app_user SET two_factor_enabled = $1 WHERE id = $2', [
      enabled,
      userId,
    ]);
  },

  async updateSettings(
    userId: number,
    updates: {
      displayName?: string | null;
      bio?: string | null;
      avatarUrl?: string | null;
      isPrivate?: boolean;
    }
  ): Promise<UserRow> {
    const { rows } = await authPool.query<UserRow>(
      `UPDATE app_user
       SET display_name = CASE WHEN $1::boolean THEN $2 ELSE display_name END,
           bio          = CASE WHEN $3::boolean THEN $4 ELSE bio END,
           avatar_url   = CASE WHEN $5::boolean THEN $6 ELSE avatar_url END,
           is_private   = CASE WHEN $7::boolean THEN $8 ELSE is_private END
       WHERE id = $9
       RETURNING ${USER_COLUMNS}`,
      [
        updates.displayName !== undefined,
        updates.displayName ?? null,
        updates.bio !== undefined,
        updates.bio ?? null,
        updates.avatarUrl !== undefined,
        updates.avatarUrl ?? null,
        updates.isPrivate !== undefined,
        updates.isPrivate ?? true,
        userId,
      ]
    );
    return mapRow(rows[0]);
  },

  async updateUsername(userId: number, username: string): Promise<UserRow> {
    const { rows } = await authPool.query<UserRow>(
      `UPDATE app_user SET username = $1 WHERE id = $2 RETURNING ${USER_COLUMNS}`,
      [username, userId]
    );
    return mapRow(rows[0]);
  },

  async updatePasswordHash(userId: number, passwordHash: string): Promise<void> {
    await authPool.query('UPDATE app_user SET password_hash = $1 WHERE id = $2', [
      passwordHash,
      userId,
    ]);
  },

  async deleteUser(userId: number): Promise<void> {
    await authPool.query('DELETE FROM app_user WHERE id = $1', [userId]);
  },

  async searchPublicUsers(query: string): Promise<UserRow[]> {
    const { rows } = await authPool.query<UserRow>(
      `SELECT ${USER_COLUMNS}
       FROM app_user
       WHERE enabled = true
         AND is_private = false
         AND (
           LOWER(username) LIKE LOWER('%' || $1 || '%')
           OR (display_name IS NOT NULL AND LOWER(display_name) LIKE LOWER('%' || $1 || '%'))
         )
       ORDER BY
         CASE
           WHEN LOWER(username) = LOWER($1) THEN 0
           WHEN display_name IS NOT NULL AND LOWER(display_name) = LOWER($1) THEN 1
           WHEN LOWER(username) LIKE LOWER($1 || '%') THEN 2
           WHEN display_name IS NOT NULL AND LOWER(display_name) LIKE LOWER($1 || '%') THEN 3
           ELSE 4
         END,
         username ASC`,
      [query]
    );
    return rows.map(mapRow);
  },
};
