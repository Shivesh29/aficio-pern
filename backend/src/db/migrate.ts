import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { authPool, catalogPool, closeDbPools, socialPool } from '../config/db';

interface MigrationTarget {
  name: string;
  pool: Pool;
  dir: string;
}

function parseVersionNumber(filename: string): number {
  const match = /^V(\d+)__/.exec(filename);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

async function applyMigrationsForTarget(target: MigrationTarget): Promise<void> {
  if (!fs.existsSync(target.dir)) {
    console.warn(`[migrate:${target.name}] Directory not found: ${target.dir}`);
    return;
  }

  const files = fs
    .readdirSync(target.dir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => parseVersionNumber(a) - parseVersionNumber(b) || a.localeCompare(b));

  const client = await target.pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedResult = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations'
    );
    const applied = new Set(appliedResult.rows.map((r) => r.filename));

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }
      const sql = fs.readFileSync(path.join(target.dir, file), 'utf8');
      console.log(`[migrate:${target.name}] Applying ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    console.log(`[migrate:${target.name}] Up to date (${files.length} files checked).`);
  } finally {
    client.release();
  }
}

function resolveMigrationsRoot(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'db', 'migrations'),
    path.resolve(__dirname, '..', '..', '..', 'db', 'migrations'),
  ];
  const found = candidates.find((dir) => fs.existsSync(dir));
  if (!found) {
    throw new Error(`Migrations directory not found. Checked: ${candidates.join(', ')}`);
  }
  return found;
}

async function main(): Promise<void> {
  const migrationsRoot = resolveMigrationsRoot();
  const targets: MigrationTarget[] = [
    { name: 'auth_db', pool: authPool, dir: path.join(migrationsRoot, 'auth') },
    { name: 'catalog_db', pool: catalogPool, dir: path.join(migrationsRoot, 'catalog') },
    { name: 'social_db', pool: socialPool, dir: path.join(migrationsRoot, 'social') },
  ];

  for (const target of targets) {
    await applyMigrationsForTarget(target);
  }
}

main()
  .catch((err) => {
    console.error('[migrate] Failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDbPools();
  });
