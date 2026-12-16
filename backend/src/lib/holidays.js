// Feriados nacionais, calculados para qualquer ano (sem internet e sem cadastro).
// Base: Leis 662/1949, 6.802/1980 e 14.759/2023. A Sexta-feira Santa segue o calendário oficial do governo federal.
// Carnaval e Corpus Christi são pontos facultativos, e feriados estaduais e municipais variam: o gestor lança em Equipe.
const { addDays } = require('./time');

const FIXED = [
  ['01-01', 'Confraternização Universal'], ['04-21', 'Tiradentes'], ['05-01', 'Dia do Trabalho'],
  ['09-07', 'Independência do Brasil'], ['10-12', 'Nossa Senhora Aparecida'], ['11-02', 'Finados'],
  ['11-15', 'Proclamação da República'], ['11-20', 'Consciência Negra', 2024], ['12-25', 'Natal'],
];

// Domingo de Páscoa no calendário gregoriano (algoritmo de Meeus/Jones/Butcher).
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${year}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

const holidaysOf = (year) => [
  ...FIXED.filter(([, , since = 0]) => year >= since).map(([day, name]) => ({ date: `${year}-${day}`, name })),
  { date: addDays(easter(year), -2), name: 'Sexta-feira Santa' },
].sort((a, b) => (a.date < b.date ? -1 : 1));

function nationalHolidays(from, to) {
  const list = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) list.push(...holidaysOf(y));
  return list.filter((f) => f.date >= from && f.date <= to);
}

module.exports = { nationalHolidays };
