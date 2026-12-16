// Teste de fumaça da API (banco em memória). Rode com: npm test
process.env.DB_PATH = ':memory:';
process.env.COMPANY_TZ = 'America/Sao_Paulo';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');

let server, base;
test.before(async () => {
  server = createApp().listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { body: { email, password } })).data.token;

test('login: senha errada falha, senha certa devolve token', async () => {
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'ana@empresa.test', password: 'x' } })).status, 401);
  const ok = await call('POST', '/api/auth/login', { body: { email: 'ana@empresa.test', password: 'senha123' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.role, 'funcionario');
});

test('rotas exigem login e respeitam o perfil', async () => {
  assert.equal((await call('GET', '/api/punches/today')).status, 401);
  const ana = await login('ana@empresa.test', 'senha123');
  assert.equal((await call('GET', '/api/manager/employees', { token: ana })).status, 403);
  const gestor = await login('gestor@empresa.test', 'gestor123');
  assert.equal((await call('GET', '/api/punches/today', { token: gestor })).status, 403);
});

test('marcação: ordem obrigatória, hora do servidor e comprovante', async () => {
  const t = await login('carla@empresa.test', 'senha123');
  assert.equal((await call('GET', '/api/punches/today', { token: t })).data.next_type, 'entrada');
  // fora de ordem
  assert.equal((await call('POST', '/api/punches', { token: t, body: { type: 'saida' } })).status, 409);

  // tenta forjar o horário: deve ser ignorado
  const first = await call('POST', '/api/punches', { token: t, body: { type: 'entrada', recorded_at: '2000-01-01T00:00:00Z' } });
  assert.equal(first.status, 201);
  assert.notEqual(first.data.record.recorded_at.slice(0, 4), '2000');
  assert.match(first.data.receipt.code, /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal(first.data.receipt.employee, 'Carla Mendes');

  for (const type of ['saida_intervalo', 'volta_intervalo', 'saida']) {
    assert.equal((await call('POST', '/api/punches', { token: t, body: { type } })).status, 201);
  }
  assert.equal((await call('POST', '/api/punches', { token: t, body: { type: 'entrada' } })).status, 409); // jornada encerrada
  const today = await call('GET', '/api/punches/today', { token: t });
  assert.equal(today.data.records.length, 4);
  assert.equal(today.data.next_type, null);
  const rec = await call('GET', `/api/punches/${first.data.record.id}/receipt`, { token: t });
  assert.equal(rec.data.receipt.code, first.data.receipt.code);
});

test('imutabilidade: o banco recusa UPDATE/DELETE em marcações e auditoria', () => {
  assert.throws(() => db.prepare("UPDATE time_records SET recorded_at = '2020-01-01T00:00:00Z'").run(), /imutáveis/);
  assert.throws(() => db.prepare('DELETE FROM time_records').run(), /apagadas/);
  assert.throws(() => db.prepare("UPDATE audit_log SET action = 'X'").run(), /imutável/);
  assert.throws(() => db.prepare('DELETE FROM audit_log').run(), /apagada/);
});

test('ajuste: pedido -> rejeição exige motivo -> aprovação mantém o original', async () => {
  const gestor = await login('gestor@empresa.test', 'gestor123');
  const bruno = await login('bruno@empresa.test', 'senha123');

  const pend = (await call('GET', '/api/adjustments?status=pendente', { token: gestor })).data.adjustments;
  assert.equal(pend.length, 1);
  assert.equal(pend[0].user_name, 'Bruno Lima');
  assert.equal(pend[0].kind, 'inclusao');

  // funcionário não decide
  assert.equal((await call('POST', `/api/adjustments/${pend[0].id}/approve`, { token: bruno })).status, 403);
  // rejeitar sem motivo
  assert.equal((await call('POST', `/api/adjustments/${pend[0].id}/reject`, { token: gestor, body: {} })).status, 400);

  // justificativa curta é recusada
  const bad = await call('POST', '/api/adjustments', { token: bruno, body: { work_date: pend[0].work_date, punch_type: 'entrada', new_time: '08:00', justification: 'curta' } });
  assert.equal(bad.status, 400);

  // aprova
  const ok = await call('POST', `/api/adjustments/${pend[0].id}/approve`, { token: gestor, body: { note: 'ok' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.adjustment.status, 'aprovado');
  assert.equal((await call('POST', `/api/adjustments/${pend[0].id}/approve`, { token: gestor })).status, 409); // já decidida

  // espelho: dia agora está completo e o original continua listado
  const bruno_id = db.prepare("SELECT id FROM users WHERE email = 'bruno@empresa.test'").get().id;
  const ts = await call('GET', `/api/manager/timesheet?user_id=${bruno_id}&from=${pend[0].work_date}&to=${pend[0].work_date}`, { token: gestor });
  const day = ts.data.days[0];
  assert.equal(day.effective.saida, '17:30');
  assert.equal(day.complete, true);
  assert.equal(day.adjusted, true);
  assert.equal(day.entries.filter((e) => e.source === 'original').length, 3); // original intacto
});

test('ajuste que bagunça a ordem do dia é recusado', async () => {
  const ana = await login('ana@empresa.test', 'senha123');
  const date = db.prepare("SELECT work_date FROM time_records WHERE user_id = (SELECT id FROM users WHERE email='ana@empresa.test') ORDER BY id LIMIT 1").get().work_date;
  const r = await call('POST', '/api/adjustments', { token: ana, body: { work_date: date, punch_type: 'entrada', new_time: '18:00', justification: 'Horário errado de propósito' } });
  assert.equal(r.status, 409);
});

test('CSV: só gestor, com BOM, separador ; e registro na auditoria', async () => {
  const gestor = await login('gestor@empresa.test', 'gestor123');
  const ana = await login('ana@empresa.test', 'senha123');
  assert.equal((await call('GET', '/api/manager/timesheet.csv', { token: ana })).status, 403);
  const csv = await call('GET', '/api/manager/timesheet.csv?from=2020-01-01&to=2030-12-31', { token: gestor }).catch(() => null);
  // período > 93 dias é recusado
  assert.equal(csv.status, 400);

  const today = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
  const ok = await call('GET', `/api/manager/timesheet.csv?from=${from}&to=${today}`, { token: gestor });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-disposition'), /attachment/);
  assert.ok(ok.data.startsWith('Funcionário;E-mail;Data;Entrada')); // fetch já descarta o BOM ao ler texto
  const raw = new Uint8Array(await (await fetch(`${base}/api/manager/timesheet.csv?from=${from}&to=${today}`, { headers: { Authorization: `Bearer ${gestor}` } })).arrayBuffer());
  assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf]); // BOM UTF-8 presente nos bytes
  assert.ok(ok.data.includes('Ana Souza'));

  const aud = await call('GET', '/api/manager/audit?limit=1000', { token: gestor });
  const actions = new Set(aud.data.entries.map((e) => e.action));
  for (const a of ['LOGIN', 'LOGIN_FALHA', 'PONTO_REGISTRADO', 'AJUSTE_APROVADO', 'CSV_EXPORTADO']) assert.ok(actions.has(a), `falta ${a} na auditoria`);
});

test('data inexistente devolve 400, não erro interno', async () => {
  const ana = await login('ana@empresa.test', 'senha123');
  for (const from of ['2026-13-01', '2026-02-30']) {
    assert.equal((await call('GET', `/api/punches/timesheet?from=${from}`, { token: ana })).status, 400);
  }
});

test('frontend: página, módulos e configuração pública são servidos', async () => {
  const page = await call('GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  for (const f of ['/app.js', '/lib.js', '/styles.css', '/sw.js', '/fonts/montserrat.woff2', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png']) {
    assert.equal((await fetch(base + f)).status, 200, f);
  }
  assert.equal((await call('GET', '/api/config')).data.timezone, 'America/Sao_Paulo');
});
