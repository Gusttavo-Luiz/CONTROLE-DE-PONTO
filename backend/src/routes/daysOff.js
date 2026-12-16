// Gestor: feriados e ausências justificadas. Sem user_id, vale para todos.
const express = require('express');
const db = require('../db/database');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../lib/errors');
const { nationalHolidays } = require('../lib/holidays');
const { isValidDate, addDays, dateBR, workDateOf } = require('../lib/time');
const { DAY_OFF } = require('../lib/schedule');
const { audit } = require('../lib/audit');

const router = express.Router();
router.use(requireAuth, requireRole('gestor'));

const SELECT = 'SELECT d.*, u.name AS user_name FROM days_off d LEFT JOIN users u ON u.id = d.user_id';
const format = (d) => ({
  id: d.id, user_id: d.user_id, user_name: d.user_name, from: d.from_date, to: d.to_date,
  reason: d.reason, reason_label: DAY_OFF[d.reason], note: d.note,
});
const describe = (d) => [
  d.user_name || 'Todos', DAY_OFF[d.reason],
  d.from_date === d.to_date ? dateBR(d.from_date) : `${dateBR(d.from_date)} a ${dateBR(d.to_date)}`, d.note,
].filter(Boolean).join(' · ');

router.get('/', (req, res) => {
  const today = workDateOf(new Date());
  res.json({
    days_off: db.prepare(`${SELECT} ORDER BY d.from_date DESC, d.id DESC LIMIT 200`).all().map(format),
    holidays: nationalHolidays(today, addDays(today, 365)), // automáticos: não são lançados nem removidos
  });
});

router.post('/', (req, res) => {
  const { user_id = null, from, to = from, reason, note } = req.body || {};
  if (!isValidDate(from) || !isValidDate(to) || from < '2000-01-01') throw new HttpError(400, 'Informe datas válidas');
  if (from > to) throw new HttpError(400, 'A data inicial deve ser anterior à final');
  if (addDays(from, 366) < to) throw new HttpError(400, 'Período máximo de um ano');
  if (!Object.hasOwn(DAY_OFF, String(reason))) throw new HttpError(400, 'Motivo inválido');
  const text = String(note || '').trim();
  if (text.length > 200) throw new HttpError(400, 'A observação deve ter até 200 caracteres');
  if (user_id !== null && !db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'funcionario'").get(Number(user_id))) {
    throw new HttpError(404, 'Funcionário não encontrado');
  }

  const created = db.transaction(() => {
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO days_off (user_id, from_date, to_date, reason, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(user_id === null ? null : Number(user_id), from, to, reason, text || null, req.user.id, new Date().toISOString());
    const row = db.prepare(`${SELECT} WHERE d.id = ?`).get(lastInsertRowid);
    audit(db, { user: req.user, action: 'AUSENCIA_CRIADA', entity: 'day_off', entityId: row.id, details: { text: describe(row) }, ip: req.ip });
    return row;
  })();
  res.status(201).json({ day_off: format(created) });
});

// Remover recalcula o saldo dos dias. O que foi removido continua descrito na auditoria.
router.delete('/:id', (req, res) => {
  db.transaction(() => {
    const row = db.prepare(`${SELECT} WHERE d.id = ?`).get(Number(req.params.id));
    if (!row) throw new HttpError(404, 'Lançamento não encontrado');
    db.prepare('DELETE FROM days_off WHERE id = ?').run(row.id);
    audit(db, { user: req.user, action: 'AUSENCIA_REMOVIDA', entity: 'day_off', entityId: row.id, details: { text: describe(row) }, ip: req.ip });
  })();
  res.json({ ok: true });
});

module.exports = router;
