// Criação do primeiro gestor em um banco sem dados de exemplo (banco em memória).
process.env.DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
const { seed } = require('../src/db/seed');
const { createManager, resetManagerPassword } = require('../src/db/manager');
const { createApp } = require('../src/app');

let server, base;
test.before(async () => {
  server = createApp().listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}
const login = (email, password) => call('POST', '/api/auth/login', null, { email, password });

test('gestor criado troca a senha, acessa o painel e impede os dados de exemplo', async () => {
  const m = createManager(db, { name: 'Rita Alves', email: 'Rita@Firma.com.br' });
  assert.equal(seed(db), false); // banco não está mais vazio
  assert.equal((await login('gestor@empresa.test', 'gestor123')).status, 401);

  const first = (await login('rita@firma.com.br', m.password)).data;
  assert.equal(first.user.role, 'gestor');
  assert.equal((await call('GET', '/api/manager/employees', first.token)).status, 403);
  const changed = await call('POST', '/api/auth/password', first.token, { current_password: m.password, new_password: 'senha-da-rita' });
  const list = await call('GET', '/api/manager/employees', changed.data.token);
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.employees, []);

  const log = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
  assert.ok(log.includes('GESTOR_CRIADO') && !log.includes(m.password));
});

test('recusa dados inválidos e e-mail repetido', () => {
  assert.throws(() => createManager(db, { name: 'X', email: 'x@firma.com.br' }), /nome/);
  assert.throws(() => createManager(db, { name: 'Xavier', email: 'x' }), /E-mail inválido/);
  assert.throws(() => createManager(db, { name: 'Outra Rita', email: 'RITA@firma.com.br' }), /Já existe/);
});

test('nova senha para gestor encerra a sessão anterior', async () => {
  const { token } = (await login('rita@firma.com.br', 'senha-da-rita')).data;
  const r = resetManagerPassword(db, 'rita@firma.com.br');
  assert.equal((await call('GET', '/api/auth/me', token)).status, 401);
  assert.equal((await login('rita@firma.com.br', r.password)).data.user.must_change_password, true);
  assert.throws(() => resetManagerPassword(db, 'ninguem@firma.com.br'), /Nenhum gestor/);
});

test('não roda em banco com os usuários de exemplo', () => {
  db.prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES ('Ana', 'ana@empresa.test', 'x', 'funcionario', '')").run();
  assert.throws(() => createManager(db, { name: 'Novo Gestor', email: 'novo@firma.com.br' }), /usuários de exemplo/);
});
