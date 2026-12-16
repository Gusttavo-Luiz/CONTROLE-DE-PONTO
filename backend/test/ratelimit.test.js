// Limite de tentativas de senha (banco em memória).
process.env.DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');
const { createLimiter, byIp } = require('../src/lib/rateLimit');

let server, base;
test.before(async () => {
  server = createApp().listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function post(path, body, token) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, retry: res.headers.get('retry-after'), data: await res.json() };
}
const login = (email, password) => post('/api/auth/login', { email, password });
const countAudit = (action) => db.prepare('SELECT COUNT(*) AS c FROM audit_log WHERE action = ?').get(action).c;

test('limitador: bloqueia no máximo, não prolonga e libera após o prazo', () => {
  let t = 0;
  const l = createLimiter({ max: 2, windowMs: 100, now: () => t });
  assert.equal(l.fail('a'), false);
  assert.equal(l.blockedFor('a'), 0);
  assert.equal(l.fail('a'), true);
  assert.equal(l.blockedFor('a'), 100);
  assert.equal(l.blockedFor('b'), 0);
  t = 60;
  assert.equal(l.blockedFor('a'), 40);
  t = 100;
  assert.equal(l.blockedFor('a'), 0);
  assert.equal(l.fail('a'), false); // contagem recomeçou
});

test('login: o 5º erro bloqueia, mesmo com a senha certa, e só aquele e-mail', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await login('ana@empresa.test', 'x')).status, 401);
  const fifth = await login(' ANA@empresa.test ', 'x'); // variar maiúsculas e espaços não burla
  assert.equal(fifth.status, 429);
  assert.match(fifth.data.error, /15 minutos/);
  assert.ok(Number(fifth.retry) > 0);
  assert.equal((await login('ana@empresa.test', 'senha123')).status, 429);
  assert.equal((await login('carla@empresa.test', 'senha123')).status, 200);
  assert.equal(countAudit('LOGIN_BLOQUEADO'), 1); // uma linha por bloqueio, não por tentativa
});

test('e-mail inexistente é tratado igual (não revela quem tem cadastro)', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await login('ninguem@empresa.test', 'x')).status, 401);
  assert.equal((await login('ninguem@empresa.test', 'x')).status, 429);
});

test('entrar com sucesso zera a contagem', async () => {
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 4; i++) assert.equal((await login('carla@empresa.test', 'x')).status, 401);
    assert.equal((await login('carla@empresa.test', 'senha123')).status, 200);
  }
});

test('nova senha gerada pelo gestor libera o acesso na hora', async () => {
  const gestor = (await login('gestor@empresa.test', 'gestor123')).data.token;
  const ana = db.prepare("SELECT id FROM users WHERE email = 'ana@empresa.test'").get().id;
  const { data } = await post(`/api/manager/employees/${ana}/reset-password`, {}, gestor);
  assert.equal((await login('ana@empresa.test', data.temporary_password)).status, 200);
});

test('troca de senha também limita os erros da senha atual', async () => {
  const { token } = (await login('bruno@empresa.test', 'senha123')).data;
  const change = (current_password) => post('/api/auth/password', { current_password, new_password: 'nova-senha-1' }, token);
  for (let i = 0; i < 4; i++) assert.equal((await change('x')).status, 400);
  assert.equal((await change('x')).status, 429);
  assert.equal((await change('senha123')).status, 429);
  assert.equal(countAudit('TROCA_SENHA_BLOQUEADA'), 1);
});

test('teto por IP pega quem testa vários e-mails', async () => {
  byIp.clearWhere(() => true);
  for (let i = 0; i < 49; i++) assert.equal((await login(`alvo${i}@empresa.test`, 'x')).status, 401);
  assert.equal((await login('alvo49@empresa.test', 'x')).status, 429);
  assert.equal((await login('carla@empresa.test', 'senha123')).status, 429);
});
