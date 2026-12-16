// Espelho de ponto: junta as marcações originais com os ajustes APROVADOS.
// O original nunca é alterado; quando há ajuste, o espelho usa o horário ajustado
// e mantém o original visível (superseded = true).
const { PUNCH_TYPES } = require('./constants');
const { localTimeOf, formatMinutes, workDateOf, addDays } = require('./time');
const {
  DAY_OFF, toMinutes, breakMinutes, scheduleMinutes, isWorkday, listSchedules, scheduleAt, listDaysOff, dayOffAt, dayOffLabel,
} = require('./schedule');

// Tolerância (CLT, art. 58, § 1º): variações de até 5 min por marcação, somando até 10 min no dia, não contam.
// Passou do limite, conta a diferença inteira (Súmula 366 do TST).
const TOLERANCE_PUNCH = 5;
const TOLERANCE_DAY = 10;

const STATUS = {
  completo: 'Completo', incompleto: 'Incompleto', andamento: 'Em andamento', falta: 'Falta',
  sem_intervalo: 'Sem intervalo', descanso: 'Trabalho em dia de folga', ...DAY_OFF,
};

// Marcações originais + ajustes aprovados de UM dia.
function dayState(db, userId, workDate) {
  const records = db.prepare('SELECT * FROM time_records WHERE user_id = ? AND work_date = ? ORDER BY id').all(userId, workDate);
  const adjustments = db.prepare(
    "SELECT * FROM adjustment_requests WHERE user_id = ? AND work_date = ? AND status = 'aprovado' ORDER BY id"
  ).all(userId, workDate);
  return { records, adjustments };
}

// Lista unificada de entradas do dia (originais + ajustes), ordenada por horário.
function dayEntries(records, adjustments) {
  const replaced = new Set(adjustments.filter((a) => a.target_record_id).map((a) => a.target_record_id));
  const entries = [
    ...records.map((r) => ({
      source: 'original', record_id: r.id, type: r.type, at: r.recorded_at,
      receipt_code: r.receipt_code, superseded: replaced.has(r.id),
    })),
    ...adjustments.map((a) => ({
      source: 'ajuste', adjustment_id: a.id, type: a.punch_type, at: a.new_recorded_at,
      replaces_record_id: a.target_record_id, superseded: false,
    })),
  ];
  return entries.sort((x, y) => (x.at < y.at ? -1 : 1));
}

// Horário "valido" de cada tipo (ignora originais substituídos): { entrada: iso, ... }
function effectiveMap(entries) {
  const map = {};
  for (const e of entries) if (!e.superseded) map[e.type] = e.at;
  return map;
}

// As marcações do dia precisam seguir a ordem entrada -> ... -> saida.
function isChronological(map) {
  let prev = null;
  for (const t of PUNCH_TYPES) {
    if (!map[t]) continue;
    if (prev && map[t] <= prev) return false;
    prev = map[t];
  }
  return true;
}

// Minutos trabalhados no dia, ou null se a jornada estiver incompleta.
function workedMinutes(map) {
  if (!map.entrada || !map.saida) return null;
  let ms = new Date(map.saida) - new Date(map.entrada);
  if (map.saida_intervalo && map.volta_intervalo) ms -= new Date(map.volta_intervalo) - new Date(map.saida_intervalo);
  else if (map.saida_intervalo || map.volta_intervalo) return null; // intervalo pela metade
  return Math.round(ms / 60000);
}

// Situação do dia para quem vai marcar agora: o que já vale (originais + ajustes aprovados),
// o que pode ser registrado e o que ficou para trás. Marcações anteriores à última só entram por ajuste.
function punchOptions(db, userId, workDate) {
  const { records, adjustments } = dayState(db, userId, workDate);
  const entries = dayEntries(records, adjustments).filter((e) => !e.superseded);
  const done = new Set(entries.map((e) => e.type));
  // Jornada sem intervalo: o app só pede entrada e saída.
  const schedule = scheduleAt(listSchedules(db, userId), workDate);
  const hasBreak = !schedule || schedule.break_start || done.has('saida_intervalo') || done.has('volta_intervalo');
  const types = PUNCH_TYPES.filter((t) => hasBreak || !t.endsWith('_intervalo'));
  const last = Math.max(-1, ...[...done].map((t) => types.indexOf(t)));
  const open = types.slice(last + 1);
  return {
    records, entries, types, schedule,
    options: open.map((type, i) => ({ type, skips: open.slice(0, i) })),
    missing: types.slice(0, last + 1).filter((t) => !done.has(t)),
  };
}

// Verifica se um ajuste cabe no dia (sem conflito e sem quebrar a ordem). Retorna mensagem de erro ou null.
// Usado ao solicitar e de novo ao aprovar (o dia pode ter mudado nesse meio-tempo).
function checkAdjustmentFits(db, adj) {
  const { records, adjustments } = dayState(db, adj.user_id, adj.work_date);
  if (adj.target_record_id && adjustments.some((a) => a.target_record_id === adj.target_record_id)) {
    return 'Esta marcação já possui um ajuste aprovado.';
  }
  if (!adj.target_record_id && adjustments.some((a) => a.punch_type === adj.punch_type)) {
    return 'Já existe um ajuste aprovado para este tipo de marcação neste dia.';
  }
  if (!adj.target_record_id && records.some((r) => r.type === adj.punch_type)) {
    return 'Esta marcação foi registrada depois do pedido. Rejeite, e o funcionário pode pedir a correção do horário.';
  }
  const map = effectiveMap(dayEntries(records, adjustments));
  map[adj.punch_type] = adj.new_recorded_at;
  if (!isChronological(map)) return 'O horário informado deixa as marcações do dia fora de ordem.';
  return null;
}

// Horas previstas, saldo e atraso de um dia. "times" são os horários que valem, em HH:MM.
// Saldo null = não dá para calcular (dia incompleto, em andamento ou anterior à jornada).
function dayBalance({ schedule, dayOff, workDate, times, total, hasEntries }) {
  if (!schedule) return { expected: null, balance: null, late: 0 };
  const excused = dayOff && dayOff.reason !== 'compensacao';
  const expected = isWorkday(schedule, workDate) && !excused ? scheduleMinutes(schedule) : 0;
  if (!hasEntries) return { expected, balance: 0 - expected, late: 0 };

  const entered = expected && times.entrada ? toMinutes(times.entrada) - toMinutes(schedule.start) : 0;
  const late = entered > TOLERANCE_PUNCH ? entered : 0;
  if (total === null) return { expected, balance: null, late };
  if (!expected) return { expected, balance: total, late };

  // O intervalo é comparado pela duração: almoçar mais cedo ou mais tarde não é atraso.
  const took = times.saida_intervalo ? toMinutes(times.volta_intervalo) - toMinutes(times.saida_intervalo) : 0;
  const variations = [entered, took - breakMinutes(schedule), toMinutes(times.saida) - toMinutes(schedule.end)].map(Math.abs);
  const tolerated = variations.every((v) => v <= TOLERANCE_PUNCH) && variations.reduce((a, b) => a + b) <= TOLERANCE_DAY;
  return { expected, balance: tolerated ? 0 : total - expected, late };
}

// Espelho de ponto de um funcionário no período: dias com marcação/ajuste e dias previstos sem marcação.
function buildTimesheet(db, userId, from, to) {
  const records = db.prepare(
    'SELECT * FROM time_records WHERE user_id = ? AND work_date BETWEEN ? AND ? ORDER BY id'
  ).all(userId, from, to);
  const adjustments = db.prepare(
    "SELECT * FROM adjustment_requests WHERE user_id = ? AND status = 'aprovado' AND work_date BETWEEN ? AND ? ORDER BY id"
  ).all(userId, from, to);

  const today = workDateOf(new Date());
  const schedules = listSchedules(db, userId);
  const daysOff = listDaysOff(db, userId, from, to);
  const found = new Set([...records.map((r) => r.work_date), ...adjustments.map((a) => a.work_date)]);
  // Dias de trabalho que já passaram entram mesmo sem marcação (falta, feriado, férias...).
  const start = schedules.length && schedules[0].valid_from > from ? schedules[0].valid_from : from;
  if (schedules.length) {
    for (let d = start; d <= to && d < today; d = addDays(d, 1)) if (isWorkday(scheduleAt(schedules, d), d)) found.add(d);
  }
  const dates = [...found].sort();

  return dates.map((work_date) => {
    const entries = dayEntries(
      records.filter((r) => r.work_date === work_date),
      adjustments.filter((a) => a.work_date === work_date)
    );
    const map = effectiveMap(entries);
    const effective = {};
    for (const t of PUNCH_TYPES) effective[t] = map[t] ? localTimeOf(map[t], false) : null;
    const total_minutes = workedMinutes(map);
    const schedule = scheduleAt(schedules, work_date);
    const dayOff = dayOffAt(daysOff, work_date);
    const hasEntries = entries.length > 0;
    const { expected, balance, late } = dayBalance({ schedule, dayOff, workDate: work_date, times: effective, total: total_minutes, hasEntries });
    const no_break = Boolean(map.entrada && map.saida && !map.saida_intervalo && !map.volta_intervalo
      && (!schedule || (schedule.break_start && expected > 0)));
    let status;
    if (!hasEntries) status = dayOff ? dayOff.reason : 'falta';
    else if (total_minutes === null) status = work_date === today ? 'andamento' : 'incompleto';
    else if (dayOff) status = dayOff.reason;
    else if (schedule && !isWorkday(schedule, work_date)) status = 'descanso';
    else status = no_break ? 'sem_intervalo' : 'completo';
    return {
      work_date,
      entries: entries.map((e) => ({ ...e, time: localTimeOf(e.at) })),
      effective,
      total_minutes,
      total: formatMinutes(total_minutes),
      complete: total_minutes !== null,
      no_break,
      status,
      status_label: dayOff && status === dayOff.reason ? dayOffLabel(dayOff) : STATUS[status],
      expected_minutes: expected,
      balance_minutes: balance,
      late_minutes: late,
      adjusted: entries.some((e) => e.source === 'ajuste'),
    };
  });
}

// Totais do período e o banco de horas acumulado desde o início da jornada até o fim do período.
function buildSummary(db, userId, days, to) {
  const sum = (list, f) => list.reduce((t, d) => t + (f(d) || 0), 0);
  const balance = (d) => d.balance_minutes;
  const [first] = listSchedules(db, userId);
  const all = first && first.valid_from <= to ? buildTimesheet(db, userId, first.valid_from, to) : [];
  return {
    worked_minutes: sum(days, (d) => d.total_minutes),
    expected_minutes: sum(days, (d) => (d.balance_minutes === null ? 0 : d.expected_minutes)), // só dias já apurados, como o saldo
    credit_minutes: sum(days, (d) => Math.max(0, balance(d))),
    debit_minutes: sum(days, (d) => Math.max(0, -balance(d))),
    balance_minutes: sum(days, balance),
    absences: days.filter((d) => d.status === 'falta').length,
    bank_minutes: sum(all, balance),
    bank_pending_days: all.filter((d) => d.status === 'incompleto').length, // fora do banco até serem ajustados
  };
}

module.exports = { TOLERANCE_PUNCH, buildSummary, punchOptions, buildTimesheet, checkAdjustmentFits };
