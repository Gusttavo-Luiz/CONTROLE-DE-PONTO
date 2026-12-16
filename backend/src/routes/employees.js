// Gestor: cadastro de funcionários. Ninguém é apagado, só desativado: o histórico de ponto precisa continuar.
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../lib/errors');
const { temporaryPassword } = require('../lib/password');
const { readName, readEmail } = require('../lib/userFields');
const { unblockUser } = require('../lib/rateLimit');
const { audit } = require('../lib/audit');
const { workDateOf, dateBR } = require('../lib/time');
const {
  DEFAULT, describeSchedule, listSchedules, scheduleAt, readSchedule, readStartDate, saveSchedule, replaceSchedule, suspendSchedule, resumeSchedule,
} = require('../lib/schedule');

const router = express.Router();
router.use(requireAuth, requireRole('gestor'));

const COLUMNS = 'id, name, email, active, must_change_password, created_at';
const formatSchedule = (s) => s && {
  valid_from: s.valid_from, start: s.start, break_start: s.break_start, break_end: s.break_end, end: s.end,
  weekdays: [...s.weekdays].map(Number), text: describeSchedule(s),
};
function format(e) {
  const list = listSchedules(db, e.id);
  return {
    ...e, active: Boolean(e.active), must_change_password: Boolean(e.must_change_password),
    schedule: formatSchedule(scheduleAt(list, workDateOf(new Date())) || list[0] || null), // ainda não começou: mostra a primeira
    schedules: list.map(formatSchedule),
  };
}
const auditSchedule = (req, employee, validFrom, s, replaced = []) => audit(db, {
  user: req.user, action: 'JORNADA_DEFINIDA', entity: 'user', entityId: employee.id, ip: req.ip,
  details: { text: `${employee.name} · a partir de ${dateBR(validFrom)}: ${describeSchedule(s)}${
    replaced.length ? ` · substituiu: ${replaced.map((x) => `${dateBR(x.valid_from)} (${describeSchedule(x)})`).join('; ')}` : ''}` },
});

function find(id) {
  const e = db.prepare(`SELECT ${COLUMNS} FROM users WHERE id = ? AND role = 'funcionario'`).get(Number(id));
  if (!e) throw new HttpError(404, 'Funcionário não encontrado');
  return format(e);
}

function checkEmailFree(email, exceptId = 0) {
  if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(email, exceptId)) {
    throw new HttpError(409, 'Já existe um usuário com este e-mail (pode estar desativado).');
  }
}

// Inclui os desativados: o gestor ainda precisa consultar o histórico deles.
router.get('/', (req, res) => {
  res.json({
    employees: db.prepare(`SELECT ${COLUMNS} FROM users WHERE role = 'funcionario' ORDER BY active DESC, name COLLATE NOCASE`).all().map(format),
  });
});

// A senha provisória só aparece nesta resposta: o banco guarda apenas o hash e a auditoria não a registra.
router.post('/', (req, res) => {
  const body = req.body || {};
  const name = readName(body.name);
  const email = readEmail(body.email);
  const schedule = body.schedule === undefined ? DEFAULT : readSchedule(body.schedule);
  const validFrom = readStartDate(body.valid_from);
  const password = temporaryPassword();
  const hash = bcrypt.hashSync(password, 10);

  const id = db.transaction(() => {
    checkEmailFree(email);
    const at = new Date().toISOString();
    const info = db.prepare(
      "INSERT INTO users (name, email, password_hash, role, must_change_password, created_at) VALUES (?, ?, ?, 'funcionario', 1, ?)"
    ).run(name, email, hash, at);
    audit(db, { user: req.user, action: 'FUNCIONARIO_CRIADO', entity: 'user', entityId: info.lastInsertRowid,
                details: { name, email }, ip: req.ip, at });
    saveSchedule(db, info.lastInsertRowid, validFrom, schedule, req.user.id);
    auditSchedule(req, { id: info.lastInsertRowid, name }, validFrom, schedule);
    return info.lastInsertRowid;
  })();
  res.status(201).json({ employee: find(id), temporary_password: password });
});

// Altera nome, e-mail e/ou situação. Só muda o que vier no corpo.
router.patch('/:id', (req, res) => {
  const body = req.body || {};
  if (body.active !== undefined && typeof body.active !== 'boolean') throw new HttpError(400, 'Situação inválida');

  const employee = db.transaction(() => {
    const before = find(req.params.id);
    const after = {
      name: body.name === undefined ? before.name : readName(body.name),
      email: body.email === undefined ? before.email : readEmail(body.email),
      active: body.active === undefined ? before.active : body.active,
    };
    checkEmailFree(after.email, before.id);

    const log = (action, details) => audit(db, { user: req.user, action, entity: 'user', entityId: before.id, details, ip: req.ip });
    if (after.name !== before.name || after.email !== before.email) {
      log('FUNCIONARIO_ALTERADO', { employee_id: before.id, before: { name: before.name, email: before.email }, after: { name: after.name, email: after.email } });
    }
    if (after.active !== before.active) {
      (after.active ? resumeSchedule : suspendSchedule)(db, before.id, req.user.id);
      log(after.active ? 'FUNCIONARIO_REATIVADO' : 'FUNCIONARIO_DESATIVADO', { employee_id: before.id, name: after.name });
    }
    // Ao desativar, as sessões abertas deixam de valer mesmo que o acesso seja reativado depois.
    db.prepare('UPDATE users SET name = ?, email = ?, active = ?, session_version = session_version + ? WHERE id = ?')
      .run(after.name, after.email, after.active ? 1 : 0, before.active && !after.active ? 1 : 0, before.id);
    return find(before.id);
  })();
  res.json({ employee });
});

// Define a jornada a partir de uma data (hoje, se omitida). Substitui a que começar nessa data ou depois dela.
router.put('/:id/schedule', (req, res) => {
  const employee = find(req.params.id);
  if (!employee.active) throw new HttpError(409, 'Reative o funcionário antes de mudar a jornada.');
  const schedule = readSchedule(req.body);
  const validFrom = readStartDate((req.body || {}).valid_from);
  db.transaction(() => {
    const replaced = replaceSchedule(db, employee.id, validFrom, schedule, req.user.id);
    auditSchedule(req, employee, validFrom, schedule, replaced);
  })();
  res.json({ employee: find(employee.id) });
});

// Esqueceu a senha: gera outra provisória e derruba as sessões abertas.
router.post('/:id/reset-password', (req, res) => {
  const employee = find(req.params.id);
  if (!employee.active) throw new HttpError(409, 'Reative o funcionário antes de redefinir a senha.');
  const password = temporaryPassword();
  const hash = bcrypt.hashSync(password, 10);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, session_version = session_version + 1 WHERE id = ?')
      .run(hash, employee.id);
    audit(db, { user: req.user, action: 'SENHA_REDEFINIDA', entity: 'user', entityId: employee.id,
                details: { employee_id: employee.id, name: employee.name }, ip: req.ip });
  })();
  unblockUser(employee);
  res.json({ employee: find(employee.id), temporary_password: password });
});

module.exports = router;
