// Lê e valida ?from=AAAA-MM-DD&to=AAAA-MM-DD. Padrão: do dia 1 do mês até hoje.
const { HttpError } = require('./errors');
const { workDateOf, isValidDate, addDays } = require('./time');

function parseRange(query) {
  const today = workDateOf(new Date());
  const to = query.to || today;
  const from = query.from || `${today.slice(0, 8)}01`;
  if (!isValidDate(from) || !isValidDate(to)) throw new HttpError(400, 'Datas devem estar no formato AAAA-MM-DD');
  if (from > to) throw new HttpError(400, 'A data inicial deve ser anterior à final');
  if (addDays(from, 92) < to) throw new HttpError(400, 'Período máximo de 93 dias');
  return { from, to };
}
module.exports = { parseRange };
