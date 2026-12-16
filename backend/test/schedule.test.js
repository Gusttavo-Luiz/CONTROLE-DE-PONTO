// Jornada, tolerância, faltas, ausências e banco de horas (banco em memória).
process.env.DB_PATH = ':memory:';
process.env.COMPANY_TZ = 'America/Sao_Paulo';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');
const { nationalHolidays } = require('../src/lib/holidays');
const { workDateOf, localToUtcIso, addDays } = require('../src/lib/time');

let server, base, gestor;
async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (res.headers.get('content-type') || '').includes('json');
  return { status: res.status, data: json ? await res.json() : await res.text() };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', null, { email, password })).data.token;
test.before(async () => {
  server = createApp().listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  gestor = await login('gestor@empresa.test', 'gestor123');
});
test.after(() => server.close());

const EMP = '/api/manager/employees';
const today = workDateOf(new Date());
// Segunda-feira de uma semana já terminada e sem feriado nacional.
let monday = addDays(today, -14);
while (new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1 || nationalHolidays(monday, addDays(monday, 6)).length) monday = addDays(monday, -1);
const day = (n) => addDays(monday, n);

const STD = { start: '08:00', break_start: '12:00', break_end: '13:00', end: '17:00', weekdays: [1, 2, 3, 4, 5] };
let seq = 0;
async function hire(schedule = STD, validFrom = monday) {
  const r = await call('POST', EMP, gestor, { name: `Pessoa ${++seq}`, email: `p${seq}@empresa.test`, schedule, valid_from: validFrom });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.employee.id;
}
function work(id, date, ...times) {
  const types = times.length === 2 ? ['entrada', 'saida'] : ['entrada', 'saida_intervalo', 'volta_intervalo', 'saida'];
  times.forEach((t, i) => t && db.prepare(
    'INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (?, ?, ?, ?, ?)'
  ).run(id, types[i], localToUtcIso(date, t), date, `S-${id}-${date}-${i}`));
}
const sheet = async (id, from = day(0), to = day(6)) => (await call('GET', `/api/manager/timesheet?user_id=${id}&from=${from}&to=${to}`, gestor)).data;

test('tolerância: até 5 min por marcação e 10 no dia não contam; passou disso, conta tudo', async () => {
  const id = await hire();
  work(id, day(0), '08:05', '12:00', '13:00', '17:00'); // 5 min: tolerado
  work(id, day(1), '08:06', '12:00', '13:00', '17:00'); // 6 min: conta os 6
  work(id, day(2), '07:56', '12:00', '13:04', '17:04'); // 4 + 4 + 4 = 12 > 10: conta o saldo inteiro (+4)
  work(id, day(3), '08:00', '12:30', '13:30', '17:00'); // intervalo em outro horário, mesma duração
  work(id, day(4), '08:00', '12:00', '13:00', '19:00'); // 2 h a mais
  const s = await sheet(id);
  assert.deepEqual(s.days.map((d) => d.balance_minutes), [0, -6, 4, 0, 120]);
  assert.deepEqual(s.days.map((d) => d.late_minutes), [0, 6, 0, 0, 0]);
  assert.deepEqual([s.summary.expected_minutes, s.summary.credit_minutes, s.summary.debit_minutes, s.summary.balance_minutes], [2400, 124, 6, 118]);
});

test('falta desconta; fim de semana não aparece; trabalho na folga é todo crédito; dia incompleto fica de fora', async () => {
  const id = await hire();
  work(id, day(1), '08:00', '12:00', '13:00', null);
  work(id, day(5), '09:00', '11:00'); // sábado
  const s = await sheet(id);
  assert.deepEqual(s.days.map((d) => [d.work_date, d.status, d.balance_minutes]), [
    [day(0), 'falta', -480], [day(1), 'incompleto', null], [day(2), 'falta', -480],
    [day(3), 'falta', -480], [day(4), 'falta', -480], [day(5), 'descanso', 120],
  ]);
  assert.equal(s.summary.expected_minutes, 4 * 480); // o dia incompleto não entra
});

test('feriado e atestado abonam; folga do banco desconta; remover volta a contar falta', async () => {
  const id = await hire();
  const other = await hire();
  const off = (body) => call('POST', '/api/manager/days-off', gestor, body);
  const holiday = await off({ from: day(0), reason: 'feriado', note: 'Aniversário da cidade' });
  assert.equal(holiday.status, 201);
  await off({ user_id: id, from: day(1), to: day(2), reason: 'atestado' });
  await off({ user_id: id, from: day(3), reason: 'compensacao' });
  assert.deepEqual((await sheet(id)).days.map((d) => [d.status, d.balance_minutes]), [
    ['feriado', 0], ['atestado', 0], ['atestado', 0], ['compensacao', -480], ['falta', -480],
  ]);
  assert.deepEqual((await sheet(other)).days.map((d) => d.status), ['feriado', 'falta', 'falta', 'falta', 'falta']);

  assert.equal((await call('DELETE', `/api/manager/days-off/${holiday.data.day_off.id}`, gestor)).status, 200);
  assert.equal((await sheet(other)).days[0].status, 'falta');

  for (const bad of [{ from: '2026-02-30', reason: 'feriado' }, { from: day(2), to: day(1), reason: 'feriado' }, { from: day(0), reason: 'toString' }]) {
    assert.equal((await off(bad)).status, 400);
  }
  const ana = await login('ana@empresa.test', 'senha123');
  assert.equal((await call('GET', '/api/manager/days-off', ana)).status, 403);
});

test('mudar a jornada vale a partir da data e não mexe nos dias anteriores', async () => {
  const id = await hire();
  for (let n = 0; n < 5; n++) work(id, day(n), '08:00', '12:00', '13:00', '17:00');
  const r = await call('PUT', `${EMP}/${id}/schedule`, gestor, { start: '08:00', end: '14:00', weekdays: [1, 2, 3, 4, 5], valid_from: day(3) });
  assert.equal(r.status, 200);
  assert.deepEqual((await sheet(id)).days.map((d) => d.balance_minutes), [0, 0, 0, 120, 120]);

  // Data anterior à de uma jornada já gravada: a nova vale dali em diante e a substituída fica na auditoria.
  await call('PUT', `${EMP}/${id}/schedule`, gestor, { start: '08:00', end: '15:00', weekdays: [1, 2, 3, 4, 5], valid_from: day(2) });
  assert.deepEqual((await sheet(id)).days.map((d) => d.balance_minutes), [0, 0, 60, 60, 60]);
  assert.match(db.prepare("SELECT details FROM audit_log WHERE action = 'JORNADA_DEFINIDA' ORDER BY id DESC").get().details, /substituiu: .*08:00 às 14:00/);

  for (const bad of [{ ...STD, weekdays: [] }, { ...STD, weekdays: [7] }, { ...STD, end: '07:00' }, { ...STD, break_end: '' }, { ...STD, valid_from: 'x' }]) {
    assert.equal((await call('PUT', `${EMP}/${id}/schedule`, gestor, bad)).status, 400, JSON.stringify(bad));
  }
});

test('banco acumula desde o início da jornada, não só no período consultado', async () => {
  const id = await hire(STD, day(0));
  work(id, day(0), '08:00', '12:00', '13:00', '18:00');
  work(id, day(1), '08:00', '12:00', '13:00', '16:30');
  const s = await sheet(id, day(1), day(1));
  assert.equal(s.summary.balance_minutes, -30);
  assert.equal(s.summary.bank_minutes, 30);
  const before = await sheet(id, day(-7), day(-1));
  assert.deepEqual([before.days.length, before.summary.bank_minutes], [0, 0]);
});

test('jornada sem intervalo: marca só entrada e saída, sem aviso', async () => {
  const r = await call('POST', EMP, gestor, { name: 'Meio Período', email: 'meio@empresa.test', schedule: { start: '08:00', end: '14:00', weekdays: [0, 1, 2, 3, 4, 5, 6] }, valid_from: monday });
  const id = r.data.employee.id;
  work(id, day(0), '08:00', '14:00');
  const d = (await sheet(id, day(0), day(0))).days[0];
  assert.deepEqual([d.status, d.no_break, d.balance_minutes], ['completo', false, 0]);

  const first = await login('meio@empresa.test', r.data.temporary_password);
  const { data } = await call('POST', '/api/auth/password', first, { current_password: r.data.temporary_password, new_password: 'senha-nova-1' });
  assert.equal((await call('POST', '/api/punches', data.token, { type: 'entrada' })).status, 201);
  const t = (await call('GET', '/api/punches/today', data.token)).data;
  assert.deepEqual([t.types, t.next_type], [['entrada', 'saida'], 'saida']);
  assert.equal((await call('POST', '/api/punches', data.token, { type: 'saida' })).status, 201);
});

test('desativar encerra a jornada amanhã; reativar retoma', async () => {
  const id = await hire();
  const rows = () => db.prepare('SELECT valid_from, weekdays FROM schedules WHERE user_id = ? ORDER BY valid_from').all(id);
  await call('PATCH', `${EMP}/${id}`, gestor, { active: false });
  assert.deepEqual(rows(), [{ valid_from: monday, weekdays: '12345' }, { valid_from: addDays(today, 1), weekdays: '' }]);
  await call('PATCH', `${EMP}/${id}`, gestor, { active: true });
  assert.deepEqual(rows(), [{ valid_from: monday, weekdays: '12345' }, { valid_from: today, weekdays: '12345' }]);
});

test('funcionário vê o próprio saldo; CSV separa crédito e débito', async () => {
  const ana = await login('ana@empresa.test', 'senha123');
  const mine = (await call('GET', '/api/punches/timesheet', ana)).data;
  assert.equal(typeof mine.summary.bank_minutes, 'number');

  const id = await hire();
  work(id, day(0), '08:00', '12:00', '13:00', '18:00');
  const csv = (await call('GET', `/api/manager/timesheet.csv?user_id=${id}&from=${day(0)}&to=${day(1)}`, gestor)).data;
  const [head, a, b] = csv.replace('﻿', '').split('\r\n').map((l) => l.split(';'));
  const col = (row, name) => row[head.indexOf(name)];
  assert.deepEqual([col(a, 'Previsto'), col(a, 'Crédito'), col(a, 'Débito'), col(a, 'Situação')], ['08:00', '01:00', '', 'Completo']);
  assert.deepEqual([col(b, 'Crédito'), col(b, 'Débito'), col(b, 'Situação')], ['', '08:00', 'Falta']);
});
