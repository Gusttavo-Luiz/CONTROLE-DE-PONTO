// Funções de data/hora. O banco guarda UTC; aqui convertemos de/para o fuso da empresa.
const cfg = require('../config');

const pad = (n) => String(n).padStart(2, '0');

// Quebra um instante em partes (ano, mês, hora...) no fuso informado.
function parts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return o;
}

// "AAAA-MM-DD" do instante, no fuso da empresa.
function workDateOf(date, tz = cfg.timezone) {
  const p = parts(date, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

// "HH:MM:SS" (ou "HH:MM") de um instante UTC, no fuso da empresa.
function localTimeOf(iso, withSeconds = true, tz = cfg.timezone) {
  const p = parts(new Date(iso), tz);
  return withSeconds ? `${p.hour}:${p.minute}:${p.second}` : `${p.hour}:${p.minute}`;
}

// Diferença entre o relógio local e o UTC naquele instante (em ms).
function offsetMs(date, tz) {
  const p = parts(date, tz);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// Converte "2026-12-09" + "08:30" (hora local da empresa) para ISO em UTC.
function localToUtcIso(dateStr, timeStr, tz = cfg.timezone) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let utc = guess - offsetMs(new Date(guess), tz);
  utc = guess - offsetMs(new Date(utc), tz); // segunda passada cobre horário de verão
  return new Date(utc).toISOString();
}

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // recusa 2026-13-01 e 2026-02-30
}

function isValidTime(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const dateBR = (s) => s.split('-').reverse().join('/');
const formatMinutes = (min) => (min == null ? '' : `${pad(Math.floor(min / 60))}:${pad(min % 60)}`);

module.exports = {
  workDateOf, localTimeOf, localToUtcIso, isValidDate, isValidTime, addDays, dateBR, formatMinutes,
};
