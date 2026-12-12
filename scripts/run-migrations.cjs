const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const rootDir = path.resolve(__dirname, '..');
const migrationsDir = path.join(rootDir, 'migrations');
const { loadRuntimeEnvironment } = require('./runtime-environment.cjs');

function getRequiredEnv(key) {
  const value = process.env[key]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }

  return value;
}

function migrationRequiresNationalIdHashSecret(file, sql) {
  return (
    file.includes('national_id_hash') ||
    sql.includes('app.national_id_hash_secret')
  );
}

function isSqlMigration(file) {
  return file.endsWith('.sql');
}

function isNodeMigration(file) {
  return file.endsWith('.cjs');
}

function getBooleanEnv(key, fallback = false) {
  const value = process.env[key]?.trim().toLowerCase();
  if (!value) {
    return fallback;
  }

  if (['true', '1', 'yes'].includes(value)) {
    return true;
  }

  if (['false', '0', 'no'].includes(value)) {
    return false;
  }

  throw new Error(`Invalid boolean in environment variable ${key}: ${value}`);
}

function getClientConfig() {
  const sslEnabled = getBooleanEnv('DB_SSL', true);
  const configuredCaPath = process.env.DB_SSL_CA_PATH?.trim();
  const ca = configuredCaPath
    ? fs.readFileSync(
        path.isAbsolute(configuredCaPath)
          ? configuredCaPath
          : path.resolve(rootDir, configuredCaPath),
        'utf8',
      )
    : undefined;

  return {
    host: getRequiredEnv('DB_HOST'),
    port: Number(process.env.DB_PORT || 5432),
    user: getRequiredEnv('DB_USER'),
    password: getRequiredEnv('DB_PASS'),
    database: getRequiredEnv('DB_NAME'),
    ssl: sslEnabled
      ? {
          rejectUnauthorized: getBooleanEnv('DB_SSL_REJECT_UNAUTHORIZED', true),
          ...(ca ? { ca } : {}),
        }
      : false,
  };
}

async function run() {
  const runtimeEnvironment = loadRuntimeEnvironment({ rootDir });
  console.log(
    `Migration target: ${runtimeEnvironment.target} (branch: ${runtimeEnvironment.branch})`,
  );

  const client = new Client(getClientConfig());
  await client.connect();

  const migrationTable = await client.query(
    "SELECT to_regclass('public.schema_migrations') AS relation",
  );

  if (!migrationTable.rows[0]?.relation) {
    await client.query(`
      CREATE TABLE public.schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => isSqlMigration(file) || isNodeMigration(file))
    .sort();

  // These routines were applied through Supabase's owner migration history on
  // existing deployments. Never overwrite a live routine based only on the
  // application ledger: 042 is superseded and DEV/Production had different 047s.
  const legacyRoutine = await client.query(
    "SELECT to_regprocedure('registration_private.draft_delete_complete(uuid,uuid)') AS routine",
  );
  if (legacyRoutine.rows[0]?.routine) {
    for (const filename of [
      '042_draft_deletion_password_dependencies.sql',
      '047_credential_bearing_draft_deletion.sql',
    ]) {
      if (!files.includes(filename)) continue;
      const recorded = await client.query(
        'SELECT 1 FROM public.schema_migrations WHERE filename=$1',
        [filename],
      );
      if (!recorded.rowCount) {
        await client.end();
        throw new Error(
          'Deletion migration ledger needs owner reconciliation before running migrations. See RELEASE_READINESS.md; do not replay 042/047.',
        );
      }
    }
  }

  for (const file of files) {
    const applied = await client.query(
      'SELECT 1 FROM schema_migrations WHERE filename = $1',
      [file],
    );

    if (applied.rowCount) {
      console.log(`Skipping ${file}`);
      continue;
    }

    console.log(`Applying ${file}`);
    const migrationPath = path.join(migrationsDir, file);
    const sql = isSqlMigration(file)
      ? fs.readFileSync(migrationPath, 'utf8')
      : '';

    await client.query('BEGIN');
    try {
      if (migrationRequiresNationalIdHashSecret(file, sql)) {
        await client.query('SELECT set_config($1, $2, true)', [
          'app.national_id_hash_secret',
          getRequiredEnv('NATIONAL_ID_HASH_SECRET'),
        ]);
      }

      if (isSqlMigration(file)) {
        await client.query(sql);
      } else {
        const migration = require(migrationPath);

        if (!migration || typeof migration.up !== 'function') {
          throw new Error(`Node migration ${file} must export an up function`);
        }

        await migration.up({
          client,
          getRequiredEnv,
        });
      }

      await client.query(
        'INSERT INTO schema_migrations (filename) VALUES ($1)',
        [file],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }

  await client.end();
  console.log('Migrations complete');
}

run().catch((error) => {
  console.error('Migration failed:', error.message);
  process.exit(1);
});
