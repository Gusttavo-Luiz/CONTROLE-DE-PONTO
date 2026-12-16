// Feriados nacionais automáticos (banco em memória).
process.env.DB_PATH = ':memory:';
process.env.COMPANY_TZ = 'America/Sao_Paulo';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');
const { nationalHolidays } = require('../src/lib/holidays');
const { buildTimesheet, buildSummary } = require('../src/lib/timesheet');
const { buildToday } = require('../src/lib/today');
const { DEFAULT, saveSchedule } = require('../src/lib/schedule');
const { localToUtcIso, workDateOf } = require('../src/lib/time');

let seq = 0;
function hire(from) {
  const { lastInsertRowid: id } = db.prepare(
    "INSERT INTO users (name, email, password_hash, role, active, created_at) VALUES (?, ?, 'x', 'funcionario', 1, ?)"
  ).run(`Feriado ${++seq}`, `feriado${seq}@empresa.test`, new Date().toISOString());
  saveSchedule(db, id, from, DEFAULT);
  return Number(id);
}
const off = (userId, from, to, reason) => db.prepare(
  "INSERT INTO days_off (user_id, from_date, to_date, reason, created_at) VALUES (?, ?, ?, ?, 'x')"
).run(userId, from, to, reason);

test('calcula os dez feriados do ano, com a Sexta-feira Santa móvel', () => {
  assert.deepEqual(nationalHolidays('2027-01-01', '2027-12-31').map((f) => f.date), [
    '2027-01-01', '2027-03-26', '2027-04-21', '2027-05-01', '2027-09-07',
    '2027-10-12', '2027-11-02', '2027-11-15', '2027-11-20', '2027-12-25',
  ]);
  const friday = (y) => nationalHolidays(`${y}-01-01`, `${y}-12-31`).find((f) => f.name === 'Sexta-feira Santa').date;
  assert.deepEqual([2024, 2025, 2026, 2028, 2038].map(friday), ['2024-03-29', '2025-04-18', '2026-04-03', '2028-04-14', '2038-04-23']);
  assert.ok(!nationalHolidays('2023-11-01', '2023-11-30').some((f) => f.name === 'Consciência Negra')); // lei vale desde 2024
  assert.deepEqual(nationalHolidays('2026-12-20', '2027-01-05').map((f) => f.name), ['Natal', 'Confraternização Universal']);
});

test('feriado nacional não vira falta nem desconta; quem trabalha ganha o crédito', () => {
  const id = hire('2026-04-01');
  const days = () => buildTimesheet(db, id, '2026-04-20', '2026-04-22');
  assert.deepEqual(days().map((d) => [d.work_date, d.status, d.expected_minutes, d.balance_minutes]), [
    ['2026-04-20', 'falta', 480, -480], ['2026-04-21', 'feriado', 0, 0], ['2026-04-22', 'falta', 480, -480],
  ]);
  assert.equal(days()[1].status_label, 'Feriado (Tiradentes)');
  assert.equal(buildSummary(db, id, days(), '2026-04-22').absences, 2);

  ['08:00', '12:00'].forEach((t, i) => db.prepare(
    'INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (?, ?, ?, ?, ?)'
  ).run(id, ['entrada', 'saida'][i], localToUtcIso('2026-04-21', t), '2026-04-21', `FER-${i}`));
  assert.equal(days()[1].balance_minutes, 240);
});

test('folga do banco que passa por um feriado não desconta o feriado; férias continuam férias', () => {
  const a = hire('2026-04-01');
  const b = hire('2026-04-01');
  off(a, '2026-04-20', '2026-04-22', 'compensacao');
  off(b, '2026-04-20', '2026-04-22', 'ferias');
  const read = (id) => buildTimesheet(db, id, '2026-04-20', '2026-04-22').map((d) => [d.status, d.balance_minutes]);
  assert.deepEqual(read(a), [['compensacao', -480], ['feriado', 0], ['compensacao', -480]]);
  assert.deepEqual(read(b), [['ferias', 0], ['ferias', 0], ['ferias', 0]]);
});

test('tela Hoje mostra o feriado pelo nome, sem atraso', () => {
  const id = hire('2026-04-01');
  const p = buildToday(db, new Date(localToUtcIso('2026-04-21', '10:00'))).people.find((x) => x.user_id === id);
  assert.deepEqual([p.situation, p.situation_label, p.late_minutes], ['ausente', 'Feriado (Tiradentes)', 0]);
});

test('a API lista os próximos feriados, sem misturar com os lançamentos do gestor', async () => {
  const server = createApp().listen(0);
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const { token } = await (await fetch(`${base}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'gestor@empresa.test', password: 'gestor123' }),
    })).json();
    const r = await (await fetch(`${base}/manager/days-off`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.ok(r.holidays.length >= 9); // a Sexta-feira Santa muda de data e pode ficar fora dos 12 meses
    assert.ok(r.holidays[0].date >= workDateOf(new Date()));
    assert.ok(r.days_off.every((d) => d.id));
  } finally { server.close(); }
});
