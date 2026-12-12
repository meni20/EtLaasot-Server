const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../scripts/run-migrations.cjs'), 'utf8');
function simulate(missing) {
  return new Promise(resolve => {
    const mutations = [];
    let closed = false;
    class Client {
      async connect() {}
      async end() { closed = true; }
      async query(sql, args) {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'schema_migrations' }] };
        if (sql.includes('to_regprocedure')) return { rows: [{ routine: 'draft_delete_complete(uuid,uuid)' }] };
        if (sql.startsWith('SELECT 1 FROM')) return { rowCount: missing.includes(args[0]) ? 0 : 1 };
        mutations.push(sql);
        return { rows: [] };
      }
    }
    const messages = [];
    const result = () => resolve({ mutations, messages, closed });
    vm.runInNewContext(source, {
      __dirname: path.join(__dirname, '../scripts'),
      require(name) {
        if (name === 'pg') return { Client };
        if (name === './runtime-environment.cjs') return { loadRuntimeEnvironment: () => ({ target: 'development', branch: 'dev' }) };
        return require(name);
      },
      console: { log(message) { if (message === 'Migrations complete') result(); }, error(...values) { messages.push(values.join(' ')); } },
      process: { env: { DB_HOST: 'fake', DB_USER: 'fake', DB_PASS: 'fake', DB_NAME: 'fake', DB_SSL: 'false' }, exit: result },
    });
  });
}
for (const missing of [['042_draft_deletion_password_dependencies.sql'], ['047_credential_bearing_draft_deletion.sql']]) {
  test(`runner refuses unresolved live routine history: ${missing[0]}`, async () => {
    const result = await simulate(missing);
    assert.match(result.messages.join(' '), /owner reconciliation/);
    assert.deepEqual(result.mutations, []);
    assert.equal(result.closed, true);
  });
}
test('reconciled ledgers skip existing migrations without replacing live routines', async () => {
  const result = await simulate([]);
  assert.deepEqual(result.messages, []);
  assert.deepEqual(result.mutations, []);
  assert.equal(result.closed, true);
});
