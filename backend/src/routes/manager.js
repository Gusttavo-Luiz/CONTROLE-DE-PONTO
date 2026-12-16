// Gestor: situação de hoje, espelho de ponto, exportação (CSV e PDF) e trilha de auditoria.
const express = require('express');
const db = require('../db/database');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../lib/errors');
const { PUNCH_TYPES } = require('../lib/constants');
const { localTimeOf, localToUtcIso, addDays, dateBR, formatMinutes, workDateOf } = require('../lib/time');
const { buildTimesheet, buildSummary } = require('../lib/timesheet');
const { buildToday } = require('../lib/today');
const { checkBackup, backupStatus } = require('../lib/backup');
const { parseRange } = require('../lib/range');
const { sendTimesheetPdf } = require('../lib/timesheetPdf');
const { toCsv } = require('../lib/csv');
const { audit } = require('../lib/audit');

const router = express.Router();
router.use(requireAuth, requireRole('gestor'));

const findEmployee = (id) => {
  const e = db.prepare("SELECT id, name, email FROM users WHERE id = ? AND role = 'funcionario'").get(Number(id));
  if (!e) throw new HttpError(404, 'Funcionário não encontrado');
  return e;
};

// Quem está trabalhando, em intervalo, atrasado ou ausente agora.
router.get('/today', (req, res) => res.json({ ...buildToday(db), backup: backupStatus(db) }));

// Botão "Tentar agora" do alerta de backup. Se a cópia de hoje já existe, não faz outra.
router.post('/backup', (req, res, next) => {
  checkBackup(db, req.user).then(() => res.json({ backup: backupStatus(db) })).catch(next);
});

// Espelho de ponto de um funcionário no período.
router.get('/timesheet', (req, res) => {
  const employee = findEmployee(req.query.user_id);
  const { from, to } = parseRange(req.query);
  const days = buildTimesheet(db, employee.id, from, to);
  const total_minutes = days.reduce((sum, d) => sum + (d.total_minutes || 0), 0);
  res.json({ employee, from, to, days, total_minutes, total: formatMinutes(total_minutes), summary: buildSummary(db, employee.id, days, to) });
});

// Exportação CSV (um funcionário via ?user_id=, ou todos se omitir).
router.get('/timesheet.csv', (req, res) => {
  const { from, to } = parseRange(req.query);
  const employees = req.query.user_id
    ? [findEmployee(req.query.user_id)]
    : db.prepare("SELECT id, name, email FROM users WHERE role = 'funcionario' ORDER BY name").all(); // desativados entram se tiverem marcações no período

  const rows = [['Funcionário', 'E-mail', 'Data', 'Entrada', 'Saída intervalo', 'Volta intervalo', 'Saída', 'Total (h:min)', 'Previsto', 'Crédito', 'Débito', 'Atraso', 'Situação', 'Observação']];
  for (const emp of employees) {
    for (const d of buildTimesheet(db, emp.id, from, to)) {
      rows.push([
        emp.name, emp.email, dateBR(d.work_date),
        ...PUNCH_TYPES.map((t) => d.effective[t] || ''),
        d.total, d.expected_minutes === null ? '' : formatMinutes(d.expected_minutes),
        // Colunas separadas e sem sinal: o Excel soma, e não confunde com fórmula.
        d.balance_minutes > 0 ? formatMinutes(d.balance_minutes) : '', d.balance_minutes < 0 ? formatMinutes(-d.balance_minutes) : '',
        d.late_minutes ? formatMinutes(d.late_minutes) : '', d.status_label, [d.adjusted && 'Contém ajuste aprovado', d.no_break && 'Sem intervalo registrado'].filter(Boolean).join(' / '),
      ]);
    }
  }

  audit(db, { user: req.user, action: 'CSV_EXPORTADO', details: { user_id: req.query.user_id || 'todos', from, to }, ip: req.ip });
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="espelho-ponto_${from}_a_${to}.csv"`,
  });
  res.send(toCsv(rows));
});

// Espelho em PDF, para assinar (um funcionário via ?user_id=, ou todos se omitir).
router.get('/timesheet.pdf', (req, res, next) => {
  const range = parseRange(req.query);
  // Em "todos", quem foi desativado só entra se tiver dias no período.
  const employees = req.query.user_id
    ? [findEmployee(req.query.user_id)]
    : db.prepare("SELECT id, name, email, active FROM users WHERE role = 'funcionario' ORDER BY name").all()
      .filter((e) => e.active || buildTimesheet(db, e.id, range.from, range.to).length);
  if (!employees.length) throw new HttpError(404, 'Nenhum funcionário neste período');
  audit(db, { user: req.user, action: 'PDF_EXPORTADO', details: { user_id: req.query.user_id || 'todos', ...range }, ip: req.ip });
  sendTimesheetPdf(res, db, employees, range).catch(next);
});

// Trilha de auditoria (somente leitura). Filtros: from, to, user_id, limit.
router.get('/audit', (req, res) => {
  const { from, to } = parseRange({ from: req.query.from || addDays(workDateOf(new Date()), -7), to: req.query.to });
  const params = [localToUtcIso(from, '00:00'), localToUtcIso(addDays(to, 1), '00:00')];
  let sql = 'SELECT * FROM audit_log WHERE at >= ? AND at < ?';
  if (req.query.user_id) { sql += ' AND user_id = ?'; params.push(Number(req.query.user_id)); }
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  sql += ' ORDER BY id DESC LIMIT ?';
  params.push(limit);

  const entries = db.prepare(sql).all(...params).map((a) => ({
    ...a,
    details: a.details ? JSON.parse(a.details) : null,
    at_local: `${dateBR(workDateOf(new Date(a.at)))} ${localTimeOf(a.at)}`,
  }));
  res.json({ from, to, entries });
});

module.exports = router;
