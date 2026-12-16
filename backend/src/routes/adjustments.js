// Solicitações de ajuste: o funcionário pede (com justificativa); o gestor aprova ou rejeita.
// O registro original em time_records nunca é tocado.
const express = require('express');
const db = require('../db/database');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../lib/errors');
const { PUNCH_TYPES, PUNCH_LABELS } = require('../lib/constants');
const { workDateOf, localTimeOf, localToUtcIso, isValidDate, isValidTime } = require('../lib/time');
const { audit } = require('../lib/audit');
const { checkAdjustmentFits } = require('../lib/timesheet');

const router = express.Router();
router.use(requireAuth);

const format = (a) => ({
  id: a.id, user_id: a.user_id, user_name: a.user_name, work_date: a.work_date,
  punch_type: a.punch_type, punch_label: PUNCH_LABELS[a.punch_type],
  kind: a.target_record_id ? 'correcao' : 'inclusao',
  original_time: a.original_recorded_at ? localTimeOf(a.original_recorded_at, false) : null,
  requested_time: localTimeOf(a.new_recorded_at, false),
  justification: a.justification, status: a.status, created_at: a.created_at,
  reviewed_by_name: a.reviewed_by_name || null, reviewed_at: a.reviewed_at, review_note: a.review_note,
});

const SELECT = `
  SELECT a.*, u.name AS user_name, r.recorded_at AS original_recorded_at, rv.name AS reviewed_by_name
  FROM adjustment_requests a
  JOIN users u ON u.id = a.user_id
  LEFT JOIN time_records r ON r.id = a.target_record_id
  LEFT JOIN users rv ON rv.id = a.reviewed_by`;

// Funcionário cria uma solicitação. Se já existe marcação daquele tipo no dia, é uma correção;
// senão, é a inclusão de uma marcação esquecida.
router.post('/', requireRole('funcionario'), (req, res) => {
  const { work_date, punch_type, new_time, justification } = req.body || {};
  const now = new Date();

  if (!isValidDate(work_date) || work_date > workDateOf(now)) throw new HttpError(400, 'Data inválida (não pode ser futura)');
  if (!PUNCH_TYPES.includes(punch_type)) throw new HttpError(400, 'Tipo de marcação inválido');
  if (!isValidTime(new_time)) throw new HttpError(400, 'Horário deve estar no formato HH:MM');
  const text = String(justification || '').trim();
  if (text.length < 10 || text.length > 500) throw new HttpError(400, 'A justificativa deve ter entre 10 e 500 caracteres');

  const new_recorded_at = localToUtcIso(work_date, new_time);
  if (new_recorded_at > now.toISOString()) throw new HttpError(400, 'O horário solicitado está no futuro');

  const id = db.transaction(() => {
    const original = db.prepare('SELECT id FROM time_records WHERE user_id = ? AND work_date = ? AND type = ?')
      .get(req.user.id, work_date, punch_type);
    const target_record_id = original ? original.id : null;

    const pending = db.prepare(
      "SELECT 1 FROM adjustment_requests WHERE user_id = ? AND work_date = ? AND punch_type = ? AND status = 'pendente'"
    ).get(req.user.id, work_date, punch_type);
    if (pending) throw new HttpError(409, 'Já existe uma solicitação pendente para esta marcação.');

    const conflict = checkAdjustmentFits(db, { user_id: req.user.id, work_date, punch_type, new_recorded_at, target_record_id });
    if (conflict) throw new HttpError(409, conflict);

    const created_at = now.toISOString();
    const info = db.prepare(
      `INSERT INTO adjustment_requests (user_id, work_date, punch_type, new_recorded_at, target_record_id, justification, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(req.user.id, work_date, punch_type, new_recorded_at, target_record_id, text, created_at);

    audit(db, {
      user: req.user, action: 'AJUSTE_SOLICITADO', entity: 'adjustment_request', entityId: info.lastInsertRowid,
      details: { work_date, punch_type, new_recorded_at, target_record_id, justification: text }, ip: req.ip, at: created_at,
    });
    return info.lastInsertRowid;
  })();

  res.status(201).json({ adjustment: format(db.prepare(`${SELECT} WHERE a.id = ?`).get(id)) });
});

// Funcionário vê as próprias; gestor vê de todos. Filtro opcional: ?status=pendente|aprovado|rejeitado
router.get('/', (req, res) => {
  const where = [];
  const params = [];
  if (req.user.role === 'funcionario') { where.push('a.user_id = ?'); params.push(req.user.id); }
  if (req.query.status) {
    if (!['pendente', 'aprovado', 'rejeitado'].includes(req.query.status)) throw new HttpError(400, 'Status inválido');
    where.push('a.status = ?'); params.push(req.query.status);
  }
  const sql = `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 500`;
  res.json({ adjustments: db.prepare(sql).all(...params).map(format) });
});

// Gestor decide. Rejeitar exige uma observação.
function review(decision) {
  return (req, res) => {
    const id = Number(req.params.id);
    const note = String((req.body || {}).note || '').trim();
    if (decision === 'rejeitado' && note.length < 3) throw new HttpError(400, 'Informe o motivo da rejeição');

    db.transaction(() => {
      const adj = db.prepare('SELECT * FROM adjustment_requests WHERE id = ?').get(id);
      if (!adj) throw new HttpError(404, 'Solicitação não encontrada');
      if (adj.status !== 'pendente') throw new HttpError(409, 'Esta solicitação já foi decidida.');

      if (decision === 'aprovado') {
        const conflict = checkAdjustmentFits(db, adj); // o dia pode ter mudado desde o pedido
        if (conflict) throw new HttpError(409, conflict);
      }

      const reviewed_at = new Date().toISOString();
      db.prepare('UPDATE adjustment_requests SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?')
        .run(decision, req.user.id, reviewed_at, note || null, id);

      audit(db, {
        user: req.user, action: decision === 'aprovado' ? 'AJUSTE_APROVADO' : 'AJUSTE_REJEITADO',
        entity: 'adjustment_request', entityId: id, ip: req.ip, at: reviewed_at,
        details: { employee_id: adj.user_id, work_date: adj.work_date, punch_type: adj.punch_type,
                   new_recorded_at: adj.new_recorded_at, target_record_id: adj.target_record_id, note: note || null },
      });
    })();

    res.json({ adjustment: format(db.prepare(`${SELECT} WHERE a.id = ?`).get(id)) });
  };
}
router.post('/:id/approve', requireRole('gestor'), review('aprovado'));
router.post('/:id/reject', requireRole('gestor'), review('rejeitado'));

module.exports = router;
