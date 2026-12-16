// Funcionário: registrar ponto, ver os registros do dia, comprovante e o próprio espelho.
const express = require('express');
const crypto = require('crypto');
const cfg = require('../config');
const db = require('../db/database');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../lib/errors');
const { PUNCH_TYPES, PUNCH_LABELS } = require('../lib/constants');
const { workDateOf, localTimeOf, dateBR } = require('../lib/time');
const { audit } = require('../lib/audit');
const { buildTimesheet, buildSummary, punchOptions } = require('../lib/timesheet');
const { dayOffLabel, isWorkday, listDaysOff, dayOffAt } = require('../lib/schedule');
const { sendTimesheetPdf } = require('../lib/timesheetPdf');
const { parseRange } = require('../lib/range');

const router = express.Router();
router.use(requireAuth, requireRole('funcionario'));

// Código do comprovante, ex.: 9F3A-12BC-77D0 (único: a coluna tem UNIQUE).
const newReceiptCode = () =>
  crypto.randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g).join('-');

const formatRecord = (r) => ({
  id: r.id, type: r.type, type_label: PUNCH_LABELS[r.type], work_date: r.work_date,
  time: localTimeOf(r.recorded_at), recorded_at: r.recorded_at, receipt_code: r.receipt_code,
});

const buildReceipt = (r, user) => ({
  company: cfg.companyName,
  employee: user.name,
  date: dateBR(r.work_date),
  time: localTimeOf(r.recorded_at),
  type: r.type,
  type_label: PUNCH_LABELS[r.type],
  code: r.receipt_code,
  recorded_at_utc: r.recorded_at,
  note: 'Horário registrado pelo servidor.',
});

function scheduleNote(s, dayOff, date) {
  if (dayOff) return `Hoje: ${dayOffLabel(dayOff)}`;
  if (!s) return null;
  if (!isWorkday(s, date)) return 'Hoje é dia de folga na sua jornada';
  return `Sua jornada hoje: ${s.break_start ? `${s.start} às ${s.break_start} e ${s.break_end} às ${s.end}` : `${s.start} às ${s.end}`}`;
}

// Registros de hoje, o que pode ser marcado agora e o que ficou faltando.
router.get('/today', (req, res) => {
  const now = new Date();
  const work_date = workDateOf(now);
  const { records, entries, types, schedule, options, missing } = punchOptions(db, req.user.id, work_date);
  const next = options.length ? options[0].type : null;
  const requested = new Set(db.prepare(
    "SELECT punch_type FROM adjustment_requests WHERE user_id = ? AND work_date = ? AND status = 'pendente'"
  ).all(req.user.id, work_date).map((a) => a.punch_type));
  res.json({
    work_date,
    server_time: now.toISOString(), // o app usa isto para mostrar o relógio (nunca o do aparelho)
    next_type: next,
    next_label: next ? PUNCH_LABELS[next] : null,
    types, // marcações previstas na jornada (sem intervalo, só entrada e saída)
    schedule_note: scheduleNote(schedule, dayOffAt(listDaysOff(db, req.user.id, work_date, work_date), work_date), work_date),
    options, // a primeira é a esperada; as outras pulam as marcações em "skips"
    missing: missing.map((type) => ({ type, label: PUNCH_LABELS[type], requested: requested.has(type) })),
    records: records.map(formatRecord),
    effective: Object.fromEntries(entries.map((e) => [e.type, { time: localTimeOf(e.at, e.source === 'original'), source: e.source }])),
  });
});

// Registrar uma marcação. O horário é SEMPRE o do servidor: qualquer horário enviado no corpo é ignorado.
// Para pular marcações esquecidas, o app envia em "skip" exatamente as que o funcionário confirmou.
router.post('/', (req, res) => {
  const { type, skip = [] } = req.body || {};
  if (!PUNCH_TYPES.includes(type)) throw new HttpError(400, 'Tipo de marcação inválido');
  if (!Array.isArray(skip)) throw new HttpError(400, 'Lista de marcações puladas inválida');

  const record = db.transaction(() => {
    const now = new Date();
    const work_date = workDateOf(now);
    const { options } = punchOptions(db, req.user.id, work_date);
    if (!options.length) throw new HttpError(409, 'Sua jornada de hoje já foi encerrada.');
    const option = options.find((o) => o.type === type);
    if (!option) throw new HttpError(409, `${PUNCH_LABELS[type]}: já registrada ou ficou para trás. Solicite um ajuste.`);
    // Compara com o que foi confirmado: se o dia mudou nesse meio-tempo (outra aba), nada é pulado sem querer.
    if (option.skips.join() !== skip.join()) throw new HttpError(409, `Marcação esperada agora: ${PUNCH_LABELS[options[0].type]}.`);

    const recorded_at = now.toISOString();
    const receipt_code = newReceiptCode();
    const info = db.prepare(
      'INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (?, ?, ?, ?, ?)'
    ).run(req.user.id, type, recorded_at, work_date, receipt_code);

    audit(db, {
      user: req.user, action: 'PONTO_REGISTRADO', entity: 'time_record', entityId: info.lastInsertRowid,
      details: { type, work_date, recorded_at, receipt_code, ...(skip.length ? { skipped: skip } : {}) }, ip: req.ip, at: recorded_at,
    });
    return db.prepare('SELECT * FROM time_records WHERE id = ?').get(info.lastInsertRowid);
  })();

  res.status(201).json({ record: formatRecord(record), receipt: buildReceipt(record, req.user) });
});

// Comprovante de uma marcação (só o dono vê).
router.get('/:id/receipt', (req, res) => {
  const r = db.prepare('SELECT * FROM time_records WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!r) throw new HttpError(404, 'Marcação não encontrada');
  res.json({ receipt: buildReceipt(r, req.user) });
});

// Espelho do próprio funcionário (padrão: mês atual).
router.get('/timesheet', (req, res) => {
  const { from, to } = parseRange(req.query);
  const days = buildTimesheet(db, req.user.id, from, to);
  res.json({ from, to, days, summary: buildSummary(db, req.user.id, days, to) });
});

router.get('/timesheet.pdf', (req, res, next) => {
  const { id, name, email } = req.user;
  sendTimesheetPdf(res, db, [{ id, name, email }], parseRange(req.query)).catch(next);
});

module.exports = router;
