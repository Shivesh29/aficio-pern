import { Pool, PoolConfig } from 'pg';
import { env } from './env';

function createDbPool(database: string, max = 15): Pool {
  const config: PoolConfig = {
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    user: env.POSTGRES_USER,
    password: env.POSTGRES_PASSWORD,
    database,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };
  const pool = new Pool(config);
  pool.on('error', (err) => {
    console.error(`[pg:${database}] Unexpected idle client error:`, err.message);
  });
  return pool;
}

export const authPool = createDbPool(env.AUTH_DB_NAME, 10);
export const catalogPool = createDbPool(env.CATALOG_DB_NAME, 20);
export const socialPool = createDbPool(env.SOCIAL_DB_NAME, 15);

export type DbDomain = 'auth' | 'catalog' | 'social';

export const dbPools: Record<DbDomain, Pool> = {
  auth: authPool,
  catalog: catalogPool,
  social: socialPool,
};

async function pingPool(pool: Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

export async function checkDbHealth(): Promise<Record<DbDomain, 'up' | 'down'>> {
  const [authOk, catalogOk, socialOk] = await Promise.all([
    pingPool(authPool),
    pingPool(catalogPool),
    pingPool(socialPool),
  ]);
  return {
    auth: authOk ? 'up' : 'down',
    catalog: catalogOk ? 'up' : 'down',
    social: socialOk ? 'up' : 'down',
  };
}

export async function closeDbPools(): Promise<void> {
  await Promise.all([authPool.end(), catalogPool.end(), socialPool.end()]);
}
