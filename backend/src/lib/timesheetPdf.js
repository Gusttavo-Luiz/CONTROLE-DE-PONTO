// Espelho de ponto em PDF (A4), com totais e espaço para assinaturas. Um funcionário por página ou mais.
const PDFDocument = require('pdfkit');
const cfg = require('../config');
const { PUNCH_TYPES, PUNCH_LABELS } = require('./constants');
const { workDateOf, localTimeOf, dateBR, formatMinutes } = require('./time');
const { buildTimesheet, buildSummary } = require('./timesheet');
const { WEEKDAYS, describeSchedule, listSchedules, scheduleAt } = require('./schedule');

const MARGIN = 36;
const WIDTH = 595.28 - 2 * MARGIN;
const BOTTOM = 841.89 - MARGIN - 18; // o rodapé ocupa o resto
const INK = '#171A33', MUTED = '#5A5E78', LINE = '#C9CDE0', HEAD = '#232A5E', ZEBRA = '#F3F4FA', DOT = '#FFB627';
const COLUMNS = [
  ['Data', 78], ['Entrada', 46], ['Saída int.', 50], ['Volta int.', 50], ['Saída', 46],
  ['Total', 42], ['Previsto', 46], ['Saldo', 46], ['Situação', WIDTH - 404],
];

// A fonte padrão do PDF cobre o português. O que ela não tem vira a letra sem acento ou "?".
const safe = (text) => [...String(text)].map((c) => {
  const ok = (x) => /^[\x20-\x7E\xA0-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]+$/.test(x);
  if (ok(c)) return c;
  const plain = c.normalize('NFD').replace(/\p{M}/gu, '');
  return plain === '' || ok(plain) ? plain : '?';
}).join('');
const signed = (min) => (min == null ? '—' : min > 0 ? `+${formatMinutes(min)}` : min < 0 ? `-${formatMinutes(-min)}` : '00:00');
const weekday = (date) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];

function schedulesIn(db, userId, from, to) {
  const list = listSchedules(db, userId);
  const start = scheduleAt(list, from);
  return list.filter((s) => s === start || (s.valid_from > from && s.valid_from <= to));
}

function drawEmployee(doc, db, employee, { from, to }, now) {
  const days = buildTimesheet(db, employee.id, from, to);
  const summary = buildSummary(db, employee.id, days, to);
  const L = MARGIN;
  let y = MARGIN;

  const text = (str, x, top, { size = 9, bold = false, color = INK, ...options } = {}) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
    const value = safe(str);
    const height = doc.heightOfString(value, options);
    doc.text(value, x, top, options);
    return height;
  };
  const rule = (top, x1 = L, x2 = L + WIDTH) => doc.moveTo(x1, top).lineTo(x2, top).lineWidth(0.7).strokeColor(LINE).stroke();
  const ensure = (height, onNewPage) => {
    if (y + height <= BOTTOM) return;
    doc.addPage();
    y = MARGIN;
    y += text(`${employee.name} · ${dateBR(from)} a ${dateBR(to)} (continuação)`, L, y, { color: MUTED, width: WIDTH }) + 8;
    if (onNewPage) onNewPage();
  };

  // Cabeçalho
  doc.save().translate(L, y).scale(0.5).lineWidth(8).strokeColor(HEAD).path('M53.9 30.1A22 22 0 1 1 33.9 10.1').stroke();
  doc.lineWidth(5).path('M32 21v11l8 6').stroke().circle(47.6, 16.4, 6.5).fill(DOT).restore();
  text(cfg.companyName, L + 40, y + 2, { size: 13, bold: true, width: 240 });
  text('Controle de Ponto', L + 40, y + 18, { color: MUTED });
  text('Espelho de ponto', L + WIDTH - 220, y + 2, { size: 13, bold: true, width: 220, align: 'right' });
  text(`${dateBR(from)} a ${dateBR(to)}`, L + WIDTH - 220, y + 18, { width: 220, align: 'right' });
  y += 40;
  rule(y);
  y += 8;
  y += text(employee.name, L, y, { size: 11, bold: true, width: WIDTH }) + 1;
  y += text(employee.email, L, y, { color: MUTED, width: WIDTH }) + 3;
  const schedules = schedulesIn(db, employee.id, from, to);
  for (const s of schedules) {
    const label = schedules.length > 1 || s.valid_from > from ? `Jornada desde ${dateBR(s.valid_from)}` : 'Jornada';
    ensure(14);
    y += text(`${label}: ${describeSchedule(s)}`, L, y, { width: WIDTH }) + 1;
  }
  y += 8;

  // Tabela
  const header = () => {
    doc.rect(L, y, WIDTH, 16).fill(HEAD);
    let x = L;
    for (const [label, w] of COLUMNS) { text(label, x + 4, y + 4.5, { size: 8, bold: true, color: '#FFFFFF', width: w - 4, lineBreak: false }); x += w; }
    y += 16;
  };
  const changes = []; // ajustes do período, descritos abaixo da tabela
  header();
  if (!days.length) y += text('Nenhum dia de trabalho neste período.', L + 4, y + 6, { color: MUTED }) + 12;
  days.forEach((d, i) => {
    const adjusted = new Set();
    for (const e of d.entries.filter((x) => x.source === 'ajuste')) {
      adjusted.add(e.type);
      const original = d.entries.find((x) => x.superseded && x.type === e.type);
      changes.push(`${dateBR(d.work_date)} · ${PUNCH_LABELS[e.type]}: ${original ? `registrada às ${original.time}, corrigida para ${e.time.slice(0, 5)}` : `incluída às ${e.time.slice(0, 5)}`}`);
    }
    const cells = [
      `${dateBR(d.work_date)} ${weekday(d.work_date)}`,
      ...PUNCH_TYPES.map((t) => (d.effective[t] ? `${d.effective[t]}${adjusted.has(t) ? ' *' : ''}` : '—')),
      d.total || '—', d.expected_minutes === null ? '—' : formatMinutes(d.expected_minutes), signed(d.balance_minutes),
      [d.status_label, d.late_minutes > 0 && `atraso ${formatMinutes(d.late_minutes)}`].filter(Boolean).join(' · '),
    ];
    doc.font('Helvetica').fontSize(8.5);
    const height = Math.max(15, doc.heightOfString(safe(cells[8]), { width: COLUMNS[8][1] - 6 }) + 5);
    ensure(height, header);
    if (i % 2) doc.rect(L, y, WIDTH, height).fill(ZEBRA);
    let x = L;
    cells.forEach((value, c) => {
      const w = COLUMNS[c][1];
      text(value, x + 4, y + 3.5, { size: 8.5, width: w - 6, ...(c < 8 ? { lineBreak: false } : {}) });
      x += w;
    });
    y += height;
  });
  rule(y);
  y += 10;

  // Totais
  ensure(40);
  const totals = [
    ['Trabalhadas', formatMinutes(summary.worked_minutes)], ['Previstas', formatMinutes(summary.expected_minutes)],
    ['Crédito', formatMinutes(summary.credit_minutes)], ['Débito', formatMinutes(summary.debit_minutes)],
    ['Saldo do período', signed(summary.balance_minutes)], ['Faltas', String(summary.absences)],
    ['Banco de horas', signed(summary.bank_minutes)],
  ];
  totals.forEach(([label, value], i) => {
    const x = L + (WIDTH / totals.length) * i;
    text(label, x, y, { size: 8, color: MUTED, lineBreak: false });
    text(value, x, y + 11, { size: 12, bold: true, lineBreak: false });
  });
  y += 34;

  // Observações
  const today = workDateOf(now);
  const notes = [
    to >= today && `Período em aberto: emitido em ${dateBR(today)}. Os valores ainda podem mudar.`,
    summary.bank_pending_days > 0 && `Dias incompletos fora do banco de horas até o ajuste: ${summary.bank_pending_days}.`,
    days.length > 0 && 'Pequenas diferenças dentro da tolerância (5 min por marcação, 10 min no dia) não entram no saldo.',
    changes.length && '* Horário incluído ou corrigido por ajuste aprovado:',
    ...changes.map((c) => `   ${c}`),
  ].filter(Boolean);
  for (const note of notes) { ensure(12); y += text(note, L, y, { size: 8, color: MUTED, width: WIDTH }) + 2; }

  // Assinaturas: as duas sempre juntas na mesma página
  ensure(78);
  y += 44;
  const half = (WIDTH - 40) / 2;
  [[employee.name, 'Funcionário'], ['', 'Gestor']].forEach(([name, role], i) => {
    const x = L + i * (half + 40);
    doc.moveTo(x, y).lineTo(x + half, y).lineWidth(0.7).strokeColor(INK).stroke();
    text(name ? `${role}: ${name}` : role, x, y + 4, { size: 8.5, width: half, height: 11, ellipsis: true });
    text('Data: ____/____/________', x, y + 18, { size: 8.5, color: MUTED });
  });
}

// Monta o documento e devolve um Buffer. "compress: false" existe para os testes lerem o conteúdo.
function timesheetPdf(db, employees, range, { now = new Date(), compress = true } = {}) {
  const doc = new PDFDocument({
    size: 'A4', margin: 0, bufferPages: true, autoFirstPage: false, compress, lang: 'pt-BR',
    info: { Title: `Espelho de ponto ${dateBR(range.from)} a ${dateBR(range.to)}`, Author: cfg.companyName, CreationDate: now },
  });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const sections = employees.map((employee) => {
    doc.addPage();
    const first = doc.bufferedPageRange().count - 1;
    drawEmployee(doc, db, employee, range, now);
    return { first, count: doc.bufferedPageRange().count - first };
  });
  // Rodapé no fim, quando já se sabe quantas páginas cada pessoa ocupou.
  const issued = `Emitido em ${dateBR(workDateOf(now))} às ${localTimeOf(now.toISOString(), false)}`;
  for (const { first, count } of sections) {
    for (let p = 0; p < count; p++) {
      doc.switchToPage(first + p);
      doc.font('Helvetica').fontSize(8).fillColor(MUTED);
      doc.text(issued, MARGIN, 841.89 - MARGIN - 8, { lineBreak: false });
      doc.text(`Página ${p + 1} de ${count}`, MARGIN, 841.89 - MARGIN - 8, { width: WIDTH, align: 'right', height: 12 });
    }
  }
  doc.end();
  return done;
}

const slug = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'funcionario';

async function sendTimesheetPdf(res, db, employees, range) {
  const pdf = await timesheetPdf(db, employees, range);
  const who = employees.length === 1 ? slug(employees[0].name) : 'todos';
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="espelho-ponto_${who}_${range.from}_a_${range.to}.pdf"`,
  });
  res.send(pdf);
}

module.exports = { timesheetPdf, sendTimesheetPdf };
