// Segredo das sessões.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadSecret, secretPath } = require('../src/lib/secret');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ponto-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('gera na primeira vez, reaproveita depois e é único por instalação', () => {
  const a = path.join(dir, 'a', 'ponto.db');
  const first = loadSecret(a);
  assert.ok(first.length >= 32);
  assert.equal(loadSecret(a), first);
  assert.notEqual(loadSecret(path.join(dir, 'b', 'ponto.db')), first);
});

test('JWT_SECRET tem prioridade, mas valor curto é recusado', () => {
  const db = path.join(dir, 'c', 'ponto.db');
  const long = 'x'.repeat(32);
  assert.equal(loadSecret(db, long), long);
  assert.equal(fs.existsSync(secretPath(db)), false);
  assert.throws(() => loadSecret(db, 'troque-este-segredo'), /pelo menos 32/);
});

test('arquivo danificado impede o início em vez de usar um segredo fraco', () => {
  const db = path.join(dir, 'd', 'ponto.db');
  fs.mkdirSync(path.dirname(db));
  fs.writeFileSync(secretPath(db), '');
  assert.throws(() => loadSecret(db), /danificado/);
});
