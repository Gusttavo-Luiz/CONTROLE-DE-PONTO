// Limite de tentativas de senha. Fica em memória: reiniciar o servidor zera os bloqueios.
// Ao atingir `max` erros, a chave fica bloqueada por `windowMs` a partir do último erro.
// Tentar durante o bloqueio não o prolonga.
const { HttpError } = require('./errors');

const WINDOW_MS = 15 * 60 * 1000;

function createLimiter({ max, windowMs = WINDOW_MS, now = Date.now }) {
  const entries = new Map(); // chave -> { count, until }
  const current = (key) => {
    const e = entries.get(key);
    if (e && e.until <= now()) { entries.delete(key); return null; }
    return e || null;
  };
  return {
    // Milissegundos até liberar (0 = livre).
    blockedFor(key) {
      const e = current(key);
      return e && e.count >= max ? e.until - now() : 0;
    },
    // Registra um erro. Devolve true se foi este erro que causou o bloqueio.
    fail(key) {
      for (const k of entries.keys()) current(k); // descarta os vencidos, para a memória não crescer
      const count = (entries.get(key)?.count || 0) + 1;
      entries.set(key, { count, until: now() + windowMs });
      return count === max;
    },
    clear(key) { entries.delete(key); },
    clearWhere(test) { for (const k of entries.keys()) if (test(k)) entries.delete(k); },
  };
}

// Lança 429 se ainda houver bloqueio.
function refuseIfBlocked(res, ms) {
  if (ms <= 0) return;
  res.set('Retry-After', String(Math.ceil(ms / 1000)));
  const minutes = Math.ceil(ms / 60000);
  throw new HttpError(429, `Muitas tentativas. Tente de novo em ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`);
}

// Login: por e-mail + IP (quem erra não trava a conta para os outros aparelhos)
// e por IP (quem testa vários e-mails). O teto por IP é alto porque um escritório costuma ter um só.
const byAccount = createLimiter({ max: 5 });
const byIp = createLimiter({ max: 50 });
// Troca de senha: por usuário, para quem achou uma sessão aberta não ficar adivinhando a senha atual.
const byUser = createLimiter({ max: 5 });

const accountKey = (email, ip) => `${email.trim().toLowerCase()} ${ip}`;
// A senha foi redefinida pelo gestor: a pessoa pode entrar já com a nova.
function unblockUser({ id, email }) {
  byAccount.clearWhere((k) => k.startsWith(`${email.toLowerCase()} `));
  byUser.clear(id);
}

module.exports = { createLimiter, refuseIfBlocked, byAccount, byIp, byUser, accountKey, unblockUser };
