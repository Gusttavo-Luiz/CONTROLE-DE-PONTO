// Marcação esquecida: pular com confirmação, pedir ajuste e seguir o dia (banco em memória).
process.env.DB_PATH = ':memory:';
process.env.COMPANY_TZ = 'America/Sao_Paulo';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');
const { workDateOf, localToUtcIso, addDays } = require('../src/lib/time');

let server, base;
const tokens = {};
async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (res.headers.get('content-type') || '').includes('json');
  return { status: res.status, data: json ? await res.json() : await res.text() };
}
test.before(async () => {
  server = createApp().listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [who, pass] of [['gestor', 'gestor123'], ['ana', 'senha123'], ['bruno', 'senha123'], ['carla', 'senha123']]) {
    tokens[who] = (await call('POST', '/api/auth/login', null, { email: `${who}@empresa.test`, password: pass })).data.token;
  }
});
test.after(() => server.close());

const today = workDateOf(new Date());
const idOf = (who) => db.prepare('SELECT id FROM users WHERE email = ?').get(`${who}@empresa.test`).id;
const insert = (who, type, hhmm, date = today) => db.prepare(
  'INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (?, ?, ?, ?, ?)'
).run(idOf(who), type, localToUtcIso(date, hhmm), date, `T-${who}-${type}-${date}`);
const punch = (who, type, skip) => call('POST', '/api/punches', tokens[who], { type, skip });
const getToday = async (who) => (await call('GET', '/api/punches/today', tokens[who])).data;

test('esqueceu a saída para intervalo: registra a volta e vê o que faltou', async () => {
  insert('ana', 'entrada', '00:00');
  const before = await getToday('ana');
  assert.equal(before.next_type, 'saida_intervalo');
  assert.deepEqual(before.options.map((o) => [o.type, o.skips]), [
    ['saida_intervalo', []], ['volta_intervalo', ['saida_intervalo']], ['saida', ['saida_intervalo', 'volta_intervalo']],
  ]);

  const blind = await punch('ana', 'volta_intervalo');
  assert.equal(blind.status, 409); // sem confirmar o que está pulando, não registra
  assert.equal((await punch('ana', 'volta_intervalo', ['entrada'])).status, 409); // confirmou outra coisa
  assert.equal((await punch('ana', 'volta_intervalo', 'saida_intervalo')).status, 400);
  assert.equal((await punch('ana', 'volta_intervalo', ['saida_intervalo'])).status, 201);

  const after = await getToday('ana');
  assert.equal(after.next_type, 'saida');
  assert.deepEqual(after.missing.map((m) => [m.type, m.requested]), [['saida_intervalo', false]]);
  assert.equal((await punch('ana', 'saida_intervalo')).status, 409); // ficou para trás: só por ajuste

  const log = db.prepare("SELECT details FROM audit_log WHERE action = 'PONTO_REGISTRADO' ORDER BY id DESC LIMIT 1").get();
  assert.deepEqual(JSON.parse(log.details).skipped, ['saida_intervalo']);
});

test('ajuste aprovado conta na sequência do dia', async () => {
  insert('bruno', 'entrada', '00:00');
  const req = await call('POST', '/api/adjustments', tokens.bruno, {
    work_date: today, punch_type: 'saida_intervalo', new_time: '00:01', justification: 'Esqueci de registrar a saída',
  });
  assert.equal(req.status, 201);
  assert.equal((await getToday('bruno')).next_type, 'saida_intervalo'); // pedido ainda não vale
  await call('POST', `/api/adjustments/${req.data.adjustment.id}/approve`, tokens.gestor);

  const t = await getToday('bruno');
  assert.equal(t.next_type, 'volta_intervalo');
  assert.deepEqual(t.effective.saida_intervalo, { time: '00:01', source: 'ajuste' });
  assert.deepEqual(t.missing, []);
  assert.equal((await punch('bruno', 'volta_intervalo')).status, 201); // destravou, sem pular nada
});

test('pedido de inclusão não é aprovado se a marcação foi registrada depois', async () => {
  insert('carla', 'entrada', '00:00');
  const req = await call('POST', '/api/adjustments', tokens.carla, {
    work_date: today, punch_type: 'saida_intervalo', new_time: '00:01', justification: 'Esqueci de registrar a saída',
  });
  assert.equal((await punch('carla', 'saida_intervalo')).status, 201);
  const r = await call('POST', `/api/adjustments/${req.data.adjustment.id}/approve`, tokens.gestor);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /registrada depois/);
});

test('dia com entrada e saída, sem intervalo, é sinalizado no espelho e no CSV', async () => {
  const date = addDays(today, -20);
  insert('carla', 'entrada', '08:00', date);
  insert('carla', 'saida', '14:00', date);
  const q = `user_id=${idOf('carla')}&from=${date}&to=${date}`;
  const { days } = (await call('GET', `/api/manager/timesheet?${q}`, tokens.gestor)).data;
  assert.equal(days[0].no_break, true);
  assert.equal(days[0].total, '06:00');
  assert.match((await call('GET', `/api/manager/timesheet.csv?${q}`, tokens.gestor)).data, /Sem intervalo registrado/);
});
