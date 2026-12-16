// Situação de cada funcionário ativo neste momento, para a tela "Hoje" do gestor.
// Nada é gravado: tudo sai das marcações (com ajustes aprovados), da jornada e das ausências do dia.
const { workDateOf, localTimeOf } = require('./time');
const { PUNCH_TYPES } = require('./constants');
const { punchOptions, TOLERANCE_PUNCH } = require('./timesheet');
const { DAY_OFF, toMinutes, isWorkday, listDaysOff, dayOffAt } = require('./schedule');

// Na ordem em que aparecem na tela: primeiro o que pede atenção.
const SITUATIONS = {
  atrasado: 'Atrasado', sem_marcacao: 'Não marcou', trabalhando: 'Trabalhando', intervalo: 'Em intervalo',
  aguardando: 'Ainda não começou', encerrado: 'Encerrou', ausente: 'Ausente', folga: 'Folga',
};
const ORDER = Object.keys(SITUATIONS);

function personToday(db, user, date, nowMinutes) {
  const { entries, schedule, missing } = punchOptions(db, user.id, date);
  const times = Object.fromEntries(PUNCH_TYPES.map((t) => [t, null]));
  for (const e of entries) times[e.type] = localTimeOf(e.at, false);
  const last = PUNCH_TYPES.findLast((t) => times[t]);

  const dayOff = dayOffAt(listDaysOff(db, user.id, date, date), date);
  const expected = Boolean(schedule && isWorkday(schedule, date) && !dayOff);
  const lateBy = expected ? (times.entrada ? toMinutes(times.entrada) : nowMinutes) - toMinutes(schedule.start) : 0;

  let situation;
  if (last === 'saida') situation = 'encerrado';
  else if (last === 'saida_intervalo') situation = 'intervalo';
  else if (last) situation = 'trabalhando';
  else if (dayOff) situation = 'ausente';
  else if (!expected) situation = 'folga';
  else if (nowMinutes >= toMinutes(schedule.end)) situation = 'sem_marcacao';
  else situation = lateBy > TOLERANCE_PUNCH ? 'atrasado' : 'aguardando';

  return {
    user_id: user.id, name: user.name,
    situation,
    situation_label: situation === 'ausente' ? DAY_OFF[dayOff.reason] : SITUATIONS[situation],
    expected: expected ? { start: schedule.start, end: schedule.end } : null,
    day_off: dayOff ? DAY_OFF[dayOff.reason] : null,
    times,
    missing, // marcações que ficaram para trás
    // Quem não marcou o dia todo não está "atrasado"; sem a entrada registrada, não há como medir.
    late_minutes: lateBy > TOLERANCE_PUNCH && (times.entrada || situation === 'atrasado') ? lateBy : 0,
    // Continua em aberto depois do fim da jornada: hora extra ou saída esquecida.
    past_end: expected && ['trabalhando', 'intervalo'].includes(situation) && nowMinutes > toMinutes(schedule.end) + TOLERANCE_PUNCH,
  };
}

function buildToday(db, now = new Date()) {
  const date = workDateOf(now);
  const time = localTimeOf(now.toISOString(), false);
  const people = db.prepare("SELECT id, name FROM users WHERE role = 'funcionario' AND active = 1").all()
    .map((u) => personToday(db, u, date, toMinutes(time)))
    .sort((a, b) => ORDER.indexOf(a.situation) - ORDER.indexOf(b.situation) || a.name.localeCompare(b.name, 'pt-BR'));
  const counts = Object.fromEntries(ORDER.map((s) => [s, people.filter((p) => p.situation === s).length]));
  return { date, time, counts, people };
}

module.exports = { buildToday };
