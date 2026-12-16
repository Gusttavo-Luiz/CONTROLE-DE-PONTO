// Espelho em PDF: conteúdo, paginação, permissões e auditoria (banco em memória).
process.env.DB_PATH = ':memory:';
process.env.COMPANY_TZ = 'America/Sao_Paulo';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const db = require('../src/db/database');
require('../src/db/seed').seed(db);
const { createApp } = require('../src/app');
const { timesheetPdf } = require('../src/lib/timesheetPdf');
const { DEFAULT, saveSchedule } = require('../src/lib/schedule');
const { localToUtcIso } = require('../src/lib/time');

// O texto do PDF fica em blocos hexadecimais: [<4573> 10 <70656c686f>] TJ
const pdfText = (buf) => [...buf.toString('latin1').matchAll(/\[(.*?)\] TJ/g)]
  .map((m) => [...m[1].matchAll(/<([0-9a-f]*)>/g)].map((x) => Buffer.from(x[1], 'hex').toString('latin1')).join('')).join('\n');
const pages = (buf) => buf.toString('latin1').match(/\/Type \/Page\b(?!s)/g).length;

let seq = 0;
function hire(name) {
  const email = `pdf${++seq}@empresa.test`;
  const { lastInsertRowid: id } = db.prepare(
    "INSERT INTO users (name, email, password_hash, role, active, created_at) VALUES (?, ?, 'x', 'funcionario', 1, ?)"
  ).run(name, email, new Date().toISOString());
  saveSchedule(db, id, '2026-01-01', DEFAULT);
  return { id, name, email };
}
function work(id, date, ...times) {
  ['entrada', 'saida_intervalo', 'volta_intervalo', 'saida'].forEach((t, i) => times[i] && db.prepare(
    'INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (?, ?, ?, ?, ?)'
  ).run(id, t, localToUtcIso(date, times[i]), date, `D-${id}-${date}-${i}`));
}
const MARCH = { from: '2026-03-02', to: '2026-03-31' };

test('traz marcações, ajustes, totais e assinaturas em uma página por mês', async () => {
  const p = hire('João da Conceição');
  work(p.id, '2026-03-02', '08:20', '12:00', '13:00', '18:20');
  work(p.id, '2026-03-03', '08:00', '12:00', '13:00', '17:00');
  const { id: record } = db.prepare("SELECT id FROM time_records WHERE user_id = ? AND work_date = '2026-03-03' AND type = 'entrada'").get(p.id);
  db.prepare(`INSERT INTO adjustment_requests (user_id, work_date, punch_type, new_recorded_at, target_record_id, justification, status, created_at)
    VALUES (?, '2026-03-03', 'entrada', ?, ?, 'Relógio da portaria', 'pendente', ?)`).run(p.id, localToUtcIso('2026-03-03', '07:00'), record, new Date().toISOString());
  db.prepare("UPDATE adjustment_requests SET status = 'aprovado' WHERE user_id = ?").run(p.id);

  const buf = await timesheetPdf(db, [p], MARCH, { compress: false });
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(pages(buf), 1);
  const text = pdfText(buf);
  for (const part of ['João da Conceição', '02/03/2026 a 31/03/2026', 'Completo · atraso 00:20', '+01:00', '07:00 *',
    'registrada às 08:00:00, corrigida para 07:00', 'Falta', '-08:00', 'Funcionário: João da Conceição', 'Gestor', 'Página 1 de 1']) {
    assert.ok(text.includes(part), `faltou: ${part}`);
  }
  assert.ok(!text.includes('Período em aberto'));
});

test('período longo continua em outra página; cada pessoa começa na sua; período em aberto avisa', async () => {
  const a = hire('Pessoa A');
  const b = hire('Pessoa B 😀 Łucja');
  const buf = await timesheetPdf(db, [a, b], { from: '2026-01-05', to: '2026-04-06' }, { compress: false, now: new Date('2026-04-06T15:00:00Z') });
  assert.equal(pages(buf), 4);
  const text = pdfText(buf);
  assert.equal(text.match(/Página 2 de 2/g).length, 2);
  assert.match(text, /Período em aberto: emitido em 06\/04\/2026/);
  assert.match(text, /Pessoa B \? \?ucja/); // sem caractere quebrado
});

test('gestor baixa de um ou de todos, com auditoria; funcionário só o próprio', async () => {
  const server = createApp().listen(0);
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const login = async (email, password) => (await (await fetch(`${base}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    })).json()).token;
    const get = (path, token) => fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
    const gestor = await login('gestor@empresa.test', 'gestor123');
    const ana = await login('ana@empresa.test', 'senha123');
    const { id } = db.prepare("SELECT id FROM users WHERE email = 'ana@empresa.test'").get();

    const one = await get(`/manager/timesheet.pdf?user_id=${id}&from=2026-03-01&to=2026-03-31`, gestor);
    assert.equal(one.status, 200);
    assert.equal(one.headers.get('content-type'), 'application/pdf');
    assert.match(one.headers.get('content-disposition'), /espelho-ponto_ana-souza_2026-03-01_a_2026-03-31\.pdf/);
    assert.equal(Buffer.from(await one.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    const all = await get('/manager/timesheet.pdf', gestor);
    assert.match(all.headers.get('content-disposition'), /_todos_/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'PDF_EXPORTADO'").get().n, 2);

    assert.equal((await get('/manager/timesheet.pdf', ana)).status, 403);
    assert.equal((await get('/manager/timesheet.pdf?user_id=9999', gestor)).status, 404);
    assert.equal((await get('/punches/timesheet.pdf?from=2026-02-30', ana)).status, 400);
    const mine = await get(`/punches/timesheet.pdf?user_id=${id + 1}`, ana); // o parâmetro é ignorado
    assert.match(mine.headers.get('content-disposition'), /ana-souza/);
  } finally { server.close(); }
});
