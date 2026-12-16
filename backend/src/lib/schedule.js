// Jornada de cada funcionário e dias sem expediente (feriados, férias, atestados...).
// A jornada é versionada por data: cada linha vale de valid_from até a próxima, então mudar o horário
// de alguém não altera o saldo dos dias anteriores.
const { HttpError } = require('./errors');
const { nationalHolidays } = require('./holidays');
const { workDateOf, isValidDate, isValidTime, addDays } = require('./time');

const DEFAULT = { start: '08:00', break_start: '12:00', break_end: '13:00', end: '17:00', weekdays: '12345' };
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']; // o índice é o dia da semana

// Motivos. "compensacao" desconta do banco; os outros deixam o dia sem horas previstas.
const DAY_OFF = {
  feriado: 'Feriado', ferias: 'Férias', atestado: 'Atestado', abono: 'Folga abonada', compensacao: 'Folga do banco de horas',
};

const toMinutes = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const breakMinutes = (s) => (s.break_start ? toMinutes(s.break_end) - toMinutes(s.break_start) : 0);
const scheduleMinutes = (s) => toMinutes(s.end) - toMinutes(s.start) - breakMinutes(s);
const isWorkday = (s, date) => s.weekdays.includes(String(new Date(`${date}T12:00:00Z`).getUTCDay()));

function describeSchedule(s) {
  if (!s || !s.weekdays) return 'Sem jornada';
  const d = [...s.weekdays].map(Number);
  const inRow = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  const days = inRow ? `${WEEKDAYS[d[0]]} a ${WEEKDAYS[d.at(-1)]}` : d.map((x) => WEEKDAYS[x]).join(', ');
  return `${days}, ${s.start} às ${s.end}, ${s.break_start ? `intervalo ${s.break_start} às ${s.break_end}` : 'sem intervalo'}`;
}

// ---------- Leitura ----------
const listSchedules = (db, userId) => db.prepare('SELECT * FROM schedules WHERE user_id = ? ORDER BY valid_from').all(userId);
const scheduleAt = (list, date) => list.findLast((s) => s.valid_from <= date) || null;

// Feriados nacionais (automáticos) + lançamentos do gestor no período.
const listDaysOff = (db, userId, from, to) => [
  ...nationalHolidays(from, to).map((f) => ({ user_id: null, from_date: f.date, to_date: f.date, reason: 'feriado', holiday: f.name })),
  ...db.prepare(
    'SELECT * FROM days_off WHERE (user_id = ? OR user_id IS NULL) AND from_date <= ? AND to_date >= ? ORDER BY id'
  ).all(userId, to, from),
];
const dayOffLabel = (o) => (o.holiday ? `Feriado (${o.holiday})` : DAY_OFF[o.reason]);
// O lançamento da pessoa tem prioridade sobre o geral, menos a folga do banco: ela não desconta um feriado.
function dayOffAt(list, date) {
  const hits = list.filter((o) => o.from_date <= date && o.to_date >= date);
  const own = hits.findLast((o) => o.user_id);
  const general = hits.findLast((o) => !o.user_id);
  if (own?.reason === 'compensacao' && general?.reason === 'feriado') return general;
  return own || general || null;
}

// ---------- Validação ----------
function readSchedule(input) {
  const i = input && typeof input === 'object' ? input : {};
  const hasBreak = Boolean(i.break_start || i.break_end);
  const times = hasBreak ? [i.start, i.break_start, i.break_end, i.end] : [i.start, i.end];
  if (!times.every(isValidTime)) throw new HttpError(400, 'Preencha os horários da jornada (HH:MM)');
  if (times.some((t, n) => n > 0 && t <= times[n - 1])) throw new HttpError(400, 'Os horários da jornada devem estar em ordem, no mesmo dia');
  const days = Array.isArray(i.weekdays) ? [...new Set(i.weekdays)] : [];
  if (!days.length || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) throw new HttpError(400, 'Escolha pelo menos um dia da semana');
  return {
    start: i.start, end: i.end, weekdays: days.sort().join(''),
    break_start: hasBreak ? i.break_start : null, break_end: hasBreak ? i.break_end : null,
  };
}

function readStartDate(value) {
  const date = value === undefined ? workDateOf(new Date()) : value;
  if (!isValidDate(date) || date < '2000-01-01') throw new HttpError(400, 'Data de início da jornada inválida');
  return date;
}

// ---------- Gravação ----------
function saveSchedule(db, userId, validFrom, s, createdBy = null) {
  db.prepare(
    `INSERT INTO schedules (user_id, valid_from, start, break_start, break_end, end, weekdays, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, valid_from) DO UPDATE SET start = excluded.start, break_start = excluded.break_start,
       break_end = excluded.break_end, end = excluded.end, weekdays = excluded.weekdays,
       created_by = excluded.created_by, created_at = excluded.created_at`
  ).run(userId, validFrom, s.start, s.break_start, s.break_end, s.end, s.weekdays, createdBy, new Date().toISOString());
}

const dropAfter = (db, userId, date) => db.prepare('DELETE FROM schedules WHERE user_id = ? AND valid_from > ?').run(userId, date);

// Vale da data em diante: substitui as jornadas que começariam depois. Devolve as substituídas, para a auditoria.
function replaceSchedule(db, userId, validFrom, s, createdBy) {
  const replaced = listSchedules(db, userId).filter((x) => x.valid_from > validFrom);
  dropAfter(db, userId, validFrom);
  saveSchedule(db, userId, validFrom, s, createdBy);
  return replaced;
}

// Desativado: a partir de amanhã não há dias previstos (senão acumularia faltas).
function suspendSchedule(db, userId, createdBy) {
  const today = workDateOf(new Date());
  dropAfter(db, userId, today);
  const current = scheduleAt(listSchedules(db, userId), today) || DEFAULT;
  saveSchedule(db, userId, addDays(today, 1), { ...current, weekdays: '' }, createdBy);
}
// Reativado: volta a valer, a partir de hoje, a última jornada que tinha dias de trabalho.
function resumeSchedule(db, userId, createdBy) {
  const today = workDateOf(new Date());
  dropAfter(db, userId, today);
  const last = listSchedules(db, userId).findLast((s) => s.weekdays) || DEFAULT;
  saveSchedule(db, userId, today, last, createdBy);
}

// Quem foi cadastrado antes de existir jornada recebe a padrão, desde a primeira marcação (ou o cadastro).
function ensureSchedules(db) {
  const pending = db.prepare(`
    SELECT u.id, u.active, u.created_at, MIN(r.work_date) AS first, MAX(r.work_date) AS last
    FROM users u LEFT JOIN time_records r ON r.user_id = u.id
    WHERE u.role = 'funcionario' AND NOT EXISTS (SELECT 1 FROM schedules s WHERE s.user_id = u.id)
    GROUP BY u.id`).all();
  for (const u of pending) {
    const created = u.created_at ? workDateOf(new Date(u.created_at)) : workDateOf(new Date());
    const from = u.first && u.first < created ? u.first : created;
    saveSchedule(db, u.id, from, DEFAULT);
    if (!u.active) saveSchedule(db, u.id, addDays(u.last && u.last > from ? u.last : from, 1), { ...DEFAULT, weekdays: '' });
  }
}

module.exports = {
  DEFAULT, DAY_OFF, WEEKDAYS, toMinutes, breakMinutes, scheduleMinutes, isWorkday, describeSchedule, listSchedules, scheduleAt,
  listDaysOff, dayOffAt, dayOffLabel, readSchedule, readStartDate, saveSchedule, replaceSchedule, suspendSchedule, resumeSchedule, ensureSchedules,
};
