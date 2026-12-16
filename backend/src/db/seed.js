// Dados de exemplo: 1 gestor, 3 funcionários, 3 dias úteis de histórico e 1 ajuste pendente.
// Uso:  npm run seed   (só cria se o banco estiver vazio)
//       npm run reset  (apaga o banco e o segredo das sessões, e recria)
const bcrypt = require('bcryptjs');
const cfg = require('../config');
const { PUNCH_TYPES } = require('../lib/constants');
const { workDateOf, localToUtcIso, addDays } = require('../lib/time');
const { audit } = require('../lib/audit');
const { nationalHolidays } = require('../lib/holidays');
const { ensureSchedules } = require('../lib/schedule');

const pad = (n) => String(n).padStart(2, '0');
const addMin = (hhmm, m) => { const [h, mi] = hhmm.split(':').map(Number); const t = h * 60 + mi + m; return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; };

function lastWorkdays(n) {
  const days = [];
  let d = workDateOf(new Date());
  while (days.length < n) {
    d = addDays(d, -1);
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && !nationalHolidays(d, d).length) days.push(d); // pula fim de semana e feriado
  }
  return days; // do mais recente para o mais antigo
}

function seed(db) {
  if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0) return false;

  const now = new Date().toISOString();
  const addUser = db.prepare('INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)');
  const users = [
    ['Marina Gestora', 'gestor@empresa.test', 'gestor123', 'gestor'],
    ['Ana Souza', 'ana@empresa.test', 'senha123', 'funcionario'],
    ['Bruno Lima', 'bruno@empresa.test', 'senha123', 'funcionario'],
    ['Carla Mendes', 'carla@empresa.test', 'senha123', 'funcionario'],
  ].map(([name, email, pass, role]) => {
    const id = addUser.run(name, email, bcrypt.hashSync(pass, 10), role, now).lastInsertRowid;
    return { id: Number(id), name, role };
  });

  const insertRecord = db.prepare('INSERT INTO time_records (user_id, type, recorded_at, work_date, receipt_code) VALUES (?, ?, ?, ?, ?)');
  const base = ['08:00', '12:00', '13:00', '17:00'];
  const days = lastWorkdays(3);
  let n = 0;

  db.transaction(() => {
    users.filter((u) => u.role === 'funcionario').forEach((u, i) => {
      days.forEach((work_date, j) => {
        const shift = (i * 3 + j * 2) % 7; // pequena variação de horário por pessoa/dia
        PUNCH_TYPES.forEach((type, k) => {
          // Bruno "esqueceu" a saída no dia mais recente -> terá um ajuste pendente
          if (u.name === 'Bruno Lima' && j === 0 && type === 'saida') return;
          const hhmm = addMin(base[k], k === 0 || k === 3 ? shift : 0);
          const recorded_at = localToUtcIso(work_date, hhmm);
          const code = `SEED-${String(++n).padStart(4, '0')}-${u.id}`;
          const id = insertRecord.run(u.id, type, recorded_at, work_date, code).lastInsertRowid;
          audit(db, { user: u, action: 'PONTO_REGISTRADO', entity: 'time_record', entityId: id,
                      details: { type, work_date, recorded_at, receipt_code: code, seed: true }, at: recorded_at });
        });
      });
    });

    ensureSchedules(db); // jornada padrão, desde a primeira marcação

    const bruno = users.find((u) => u.name === 'Bruno Lima');
    const adj = {
      work_date: days[0], punch_type: 'saida', new_recorded_at: localToUtcIso(days[0], '17:30'),
      justification: 'Esqueci de registrar a saída, fiquei até 17:30 finalizando um atendimento.',
    };
    const created_at = localToUtcIso(days[0], '18:00');
    const id = db.prepare(
      `INSERT INTO adjustment_requests (user_id, work_date, punch_type, new_recorded_at, target_record_id, justification, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`
    ).run(bruno.id, adj.work_date, adj.punch_type, adj.new_recorded_at, adj.justification, created_at).lastInsertRowid;
    audit(db, { user: bruno, action: 'AJUSTE_SOLICITADO', entity: 'adjustment_request', entityId: id,
                details: { ...adj, target_record_id: null, seed: true }, at: created_at });
  })();
  return true;
}

// Usuários de exemplo têm senhas públicas (estão no README). O domínio .test não existe na internet.
const hasExampleUsers = (db) => Boolean(db.prepare("SELECT 1 FROM users WHERE email LIKE '%@empresa.test' LIMIT 1").get());

module.exports = { seed, hasExampleUsers };

// Execução direta: node src/db/seed.js [--reset]
if (require.main === module) {
  if (process.argv.includes('--reset') && cfg.dbPath !== ':memory:') {
    const fs = require('fs');
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(cfg.dbPath + suffix, { force: true });
    // Os ids recomeçam do 1: com o segredo antigo, uma sessão antiga valeria para o usuário novo.
    fs.rmSync(require('../lib/secret').secretPath(cfg.dbPath), { force: true });
  }
  const db = require('./database'); // abre o banco só depois do reset
  console.log(seed(db) ? 'Dados de exemplo criados.' : 'Banco já possui dados (use "npm run reset" para recriar).');
}
