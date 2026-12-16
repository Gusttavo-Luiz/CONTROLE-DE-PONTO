// Backup diário, limpeza das cópias antigas e restauração (banco em pasta temporária).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ponto-backup-'));
const dbPath = path.join(root, 'ponto.db');
process.env.DB_PATH = dbPath;

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { once } = require('node:events');
const cfg = require('../src/config');
const { createApp } = require('../src/app');
const { dailyBackup, manualBackup, checkBackup } = require('../src/lib/backup');

test.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });

const day = (n) => new Date(Date.UTC(2026, 0, n, 15)); // meio-dia em São Paulo
const countRecords = (d) => d.prepare('SELECT COUNT(*) AS c FROM time_records').get().c;

test('faz uma cópia por dia, completa e em um arquivo só', async () => {
  const dir = path.join(root, 'diario');
  const file = await dailyBackup(db, { dir, now: day(5) });
  assert.equal(path.basename(file), 'ponto-2026-01-05.db');
  assert.equal(await dailyBackup(db, { dir, now: day(5) }), null);
  assert.deepEqual(fs.readdirSync(dir), ['ponto-2026-01-05.db']);
  const copy = new Database(file, { readonly: true });
  assert.equal(countRecords(copy), countRecords(db));
  copy.close();
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.includes('.tmp')), []);
});

test('mantém só as mais recentes e não toca em outros arquivos', async () => {
  const dir = path.join(root, 'limpeza');
  fs.mkdirSync(dir);
  for (const f of ['empresa-2020-01-01.db', 'ponto-2020-01-01-103000.db', 'planilha.xlsx']) fs.writeFileSync(path.join(dir, f), 'x');
  for (let n = 1; n <= 5; n++) await dailyBackup(db, { dir, keep: 3, now: day(n) });
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'empresa-2020-01-01.db', 'planilha.xlsx',
    'ponto-2020-01-01-103000.db', 'ponto-2026-01-03.db', 'ponto-2026-01-04.db', 'ponto-2026-01-05.db',
  ]);
});

test('destino indisponível: dá erro e não deixa arquivo pela metade', async () => {
  const blocked = path.join(root, 'arquivo');
  fs.writeFileSync(blocked, 'não é pasta');
  await assert.rejects(dailyBackup(db, { dir: path.join(blocked, 'x'), now: day(6) }));
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.includes('.tmp')), []);
});

test('alerta do gestor: aparece na falha, mostra a última cópia e some quando o backup volta', async () => {
  const server = createApp().listen(0);
  await once(server, 'listening');
  const originalDir = cfg.backupDir;
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const call = async (method, p, token, body) => {
      const r = await fetch(base + p, {
        method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body),
      });
      return { status: r.status, data: await r.json() };
    };
    const login = async (email, password) => (await call('POST', '/auth/login', null, { email, password })).data.token;
    const gestor = await login('gestor@empresa.test', 'gestor123');
    const alert = async () => (await call('GET', '/manager/today', gestor)).data.backup;
    const logged = (action) => db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id').all(action);
    assert.equal(await alert(), null);

    cfg.backupDir = path.join(root, 'arquivo', 'x'); // "arquivo" não é uma pasta
    await Promise.all([checkBackup(db), checkBackup(db)]);
    const first = await alert();
    assert.match(first.message, /não está acessível/);
    assert.equal(first.last_at, null);
    const again = await call('POST', '/manager/backup', gestor);
    assert.deepEqual([again.status, again.data.backup.since], [200, first.since]); // continua a mesma falha
    assert.equal(logged('BACKUP_FALHOU').length, 1);

    cfg.backupDir = path.join(root, 'voltou');
    assert.equal((await call('POST', '/manager/backup', gestor)).data.backup, null);
    assert.equal(await alert(), null);
    assert.equal(fs.readdirSync(cfg.backupDir).length, 1);
    assert.deepEqual(logged('BACKUP_CRIADO').map((a) => a.user_name), ['Marina Gestora']);
    await call('POST', '/manager/backup', gestor); // já existe: não repete
    assert.equal(logged('BACKUP_CRIADO').length, 1);

    cfg.backupDir = path.join(root, 'arquivo', 'x');
    await checkBackup(db);
    assert.equal((await alert()).last_at, logged('BACKUP_CRIADO')[0].at);

    assert.equal((await call('POST', '/manager/backup', await login('ana@empresa.test', 'senha123'))).status, 403);
    assert.equal((await call('POST', '/manager/backup')).status, 401);
  } finally { cfg.backupDir = originalDir; server.close(); }
});

test('restauração: a cópia volta com os dados e as travas do momento do backup', async () => {
  const file = await manualBackup(db, { dir: path.join(root, 'manual'), now: day(7) });
  assert.equal(path.basename(file), 'ponto-2026-01-07-120000.db');
  const before = countRecords(db);
  db.prepare("INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (2, 'entrada', '2030-01-01T11:00:00.000Z', '2030-01-01', 'DEPOIS')").run();

  const restored = path.join(root, 'restaurado.db');
  fs.copyFileSync(file, restored);
  const r = new Database(restored);
  assert.equal(countRecords(r), before);
  assert.throws(() => r.prepare('DELETE FROM time_records').run(), /apagadas/);
  r.close();
});
