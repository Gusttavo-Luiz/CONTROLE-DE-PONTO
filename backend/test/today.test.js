// Tela "Hoje" do gestor, com o relógio informado pelo teste (banco em memória).
process.env.DB_PATH = ':memory:';
process.env.COMPANY_TZ = 'America/Sao_Paulo';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');
const { buildToday } = require('../src/lib/today');
const { DEFAULT, saveSchedule } = require('../src/lib/schedule');
const { localToUtcIso } = require('../src/lib/time');

const MONDAY = '2026-03-02';
const SUNDAY = '2026-03-01';
let seq = 0;
function hire({ schedule = DEFAULT, from = '2026-01-01' } = {}) {
  const name = `Pessoa ${++seq}`;
  const { lastInsertRowid: id } = db.prepare(
    "INSERT INTO users (name, email, password_hash, role, active, created_at) VALUES (?, ?, 'x', 'funcionario', 1, ?)"
  ).run(name, `hoje${seq}@empresa.test`, new Date().toISOString());
  if (schedule) saveSchedule(db, id, from, schedule);
  return id;
}
const punch = (id, type, time, date = MONDAY) => db.prepare(
  'INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (?, ?, ?, ?, ?)'
).run(id, type, localToUtcIso(date, time), date, `H-${id}-${type}`);
const board = (time, date = MONDAY) => buildToday(db, new Date(localToUtcIso(date, time)));
const at = (id, time, date) => board(time, date).people.find((p) => p.user_id === id);

test('sem marcação: ainda não começou, atrasado após a tolerância e "não marcou" no fim da jornada', () => {
  const id = hire();
  assert.deepEqual(
    ['07:00', '08:05', '08:06', '16:59', '17:00'].map((t) => { const p = at(id, t); return [p.situation, p.late_minutes]; }),
    [['aguardando', 0], ['aguardando', 0], ['atrasado', 6], ['atrasado', 539], ['sem_marcacao', 0]]
  );
});

test('acompanha as marcações do dia e mantém o atraso da entrada', () => {
  const id = hire();
  const now = (t) => at(id, t).situation;
  punch(id, 'entrada', '08:20');
  assert.deepEqual([now('09:00'), at(id, '09:00').late_minutes], ['trabalhando', 20]);
  punch(id, 'saida_intervalo', '12:00');
  assert.equal(now('12:30'), 'intervalo');
  punch(id, 'volta_intervalo', '13:00');
  assert.deepEqual([now('17:05'), at(id, '17:05').past_end], ['trabalhando', false]);
  assert.equal(at(id, '17:06').past_end, true);
  punch(id, 'saida', '17:10');
  assert.deepEqual([now('17:30'), at(id, '17:30').past_end, at(id, '17:30').late_minutes], ['encerrado', false, 20]);
});

test('entrada esquecida aparece como pendência, sem inventar atraso; ajuste aprovado conta', () => {
  const id = hire();
  punch(id, 'saida_intervalo', '12:00');
  const p = at(id, '12:10');
  assert.deepEqual([p.situation, p.missing, p.late_minutes], ['intervalo', ['entrada'], 0]);

  db.prepare(`INSERT INTO adjustment_requests (user_id, work_date, punch_type, new_recorded_at, justification, status, created_at)
    VALUES (?, ?, 'entrada', ?, 'Esqueci de marcar', 'pendente', ?)`).run(id, MONDAY, localToUtcIso(MONDAY, '08:00'), new Date().toISOString());
  assert.deepEqual(at(id, '12:10').missing, ['entrada']); // pendente ainda não vale
  db.prepare("UPDATE adjustment_requests SET status = 'aprovado' WHERE user_id = ?").run(id);
  assert.deepEqual([at(id, '12:10').missing, at(id, '12:10').times.entrada], [[], '08:00']);
});

test('folga, ausência e jornada que ainda não começou não viram atraso; desativado não aparece', () => {
  const id = hire();
  const later = hire({ from: '2026-04-01' });
  const none = hire({ schedule: null });
  const gone = hire();
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(gone);
  assert.equal(at(id, '10:00', SUNDAY).situation, 'folga');
  assert.equal(at(later, '10:00').situation, 'folga');
  assert.equal(at(none, '10:00').situation, 'folga');
  assert.equal(at(gone, '10:00'), undefined);

  db.prepare("INSERT INTO days_off (user_id, from_date, to_date, reason, created_at) VALUES (?, ?, ?, 'atestado', ?)")
    .run(id, MONDAY, MONDAY, new Date().toISOString());
  const p = at(id, '10:00');
  assert.deepEqual([p.situation, p.situation_label, p.expected], ['ausente', 'Atestado', null]);
  punch(id, 'entrada', '10:30'); // veio mesmo assim
  assert.deepEqual([at(id, '11:00').situation, at(id, '11:00').day_off, at(id, '11:00').late_minutes], ['trabalhando', 'Atestado', 0]);
});

test('totais batem com a lista, quem pede atenção vem primeiro e só o gestor acessa', async () => {
  const b = board('10:00');
  assert.equal(Object.values(b.counts).reduce((x, y) => x + y), b.people.length);
  assert.equal(b.people[0].situation, 'atrasado');
  assert.deepEqual([b.date, b.time], [MONDAY, '10:00']);

  const server = createApp().listen(0);
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const login = async (email, password) => (await (await fetch(`${base}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    })).json()).token;
    const get = async (token) => fetch(`${base}/manager/today`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    assert.equal((await get()).status, 401);
    assert.equal((await get(await login('ana@empresa.test', 'senha123'))).status, 403);
    const ok = await get(await login('gestor@empresa.test', 'gestor123'));
    assert.equal(ok.status, 200);
    assert.ok((await ok.json()).people.some((p) => p.name === 'Ana Souza'));
  } finally { server.close(); }
});
