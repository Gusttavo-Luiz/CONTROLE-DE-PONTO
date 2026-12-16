// Cadastro de funcionários e troca de senha (banco em memória).
process.env.DB_PATH = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');

let server, base, gestor;
async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}
const login = (email, password) => call('POST', '/api/auth/login', null, { email, password });

test.before(async () => {
  server = createApp().listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  gestor = (await login('gestor@empresa.test', 'gestor123')).data.token;
});
test.after(() => server.close());

const EMP = '/api/manager/employees';

test('só o gestor acessa o cadastro', async () => {
  const ana = (await login('ana@empresa.test', 'senha123')).data.token;
  assert.equal((await call('GET', EMP, ana)).status, 403);
  assert.equal((await call('POST', EMP, ana, { name: 'Intruso', email: 'x@empresa.test' })).status, 403);
  assert.equal((await call('POST', EMP, null, { name: 'Intruso', email: 'x@empresa.test' })).status, 401);
});

test('cadastro valida os dados e recusa e-mail repetido', async () => {
  assert.equal((await call('POST', EMP, gestor, { name: 'D', email: 'd@empresa.test' })).status, 400);
  assert.equal((await call('POST', EMP, gestor, { name: 'Davi', email: 'sem-arroba' })).status, 400);
  assert.equal((await call('POST', EMP, gestor, { name: 'Outra Ana', email: 'ANA@empresa.test' })).status, 409);
});

test('novo funcionário é obrigado a trocar a senha provisória', async () => {
  const created = await call('POST', EMP, gestor, { name: '  Davi   Rocha ', email: 'Davi@Empresa.test' });
  assert.equal(created.status, 201);
  assert.equal(created.data.employee.name, 'Davi Rocha');
  assert.equal(created.data.employee.password_hash, undefined);
  const temp = created.data.temporary_password;

  const first = await login('davi@empresa.test', temp);
  assert.equal(first.data.user.must_change_password, true);
  const old = first.data.token;
  assert.equal((await call('GET', '/api/punches/today', old)).status, 403); // bloqueado até trocar
  assert.equal((await call('GET', '/api/auth/me', old)).status, 200);

  const change = (current_password, new_password) => call('POST', '/api/auth/password', old, { current_password, new_password });
  assert.equal((await change('errada', 'nova-senha-1')).status, 400);
  assert.equal((await change(temp, 'curta')).status, 400);
  assert.equal((await change(temp, temp)).status, 400);
  const ok = await change(temp, 'nova-senha-1');
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.must_change_password, false);

  assert.equal((await call('GET', '/api/punches/today', ok.data.token)).status, 200);
  assert.equal((await call('GET', '/api/auth/me', old)).status, 401); // sessão antiga caiu
  assert.equal((await login('davi@empresa.test', temp)).status, 401);

  // nenhuma senha vai para a auditoria
  const log = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
  assert.ok(!log.includes(temp) && !log.includes('nova-senha-1'));
});

test('redefinir senha derruba a sessão e exige nova troca', async () => {
  const before = (await login('bruno@empresa.test', 'senha123')).data;
  const r = await call('POST', `${EMP}/${before.user.id}/reset-password`, gestor);
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/api/auth/me', before.token)).status, 401);
  assert.equal((await login('bruno@empresa.test', r.data.temporary_password)).data.user.must_change_password, true);
});

test('editar e desativar: perde o acesso, mas o histórico continua', async () => {
  const carla = (await login('carla@empresa.test', 'senha123')).data;
  const url = `${EMP}/${carla.user.id}`;
  assert.equal((await call('PATCH', url, gestor, { email: 'ana@empresa.test' })).status, 409);
  assert.equal((await call('PATCH', url, gestor, { name: 'Carla M. Dias' })).data.employee.name, 'Carla M. Dias');

  assert.equal((await call('PATCH', url, gestor, { active: false })).data.employee.active, false);
  assert.equal((await call('GET', '/api/auth/me', carla.token)).status, 401);
  assert.equal((await login('carla@empresa.test', 'senha123')).status, 401);
  assert.equal((await call('POST', `${url}/reset-password`, gestor)).status, 409);

  const from = db.prepare('SELECT MIN(work_date) AS d FROM time_records').get().d;
  const sheet = await call('GET', `/api/manager/timesheet?user_id=${carla.user.id}&from=${from}`, gestor);
  assert.equal(sheet.data.days.filter((d) => d.entries.length).length, 3); // um feriado no meio apareceria sem marcação

  await call('PATCH', url, gestor, { active: true });
  assert.equal((await call('GET', '/api/auth/me', carla.token)).status, 401); // a sessão antiga não volta
  assert.equal((await login('carla@empresa.test', 'senha123')).status, 200);

  const me = (await call('GET', '/api/auth/me', gestor)).data.user.id;
  assert.equal((await call('PATCH', `${EMP}/${me}`, gestor, { active: false })).status, 404); // gestor não é alterável por aqui
});
