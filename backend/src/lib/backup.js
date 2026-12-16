// Backup do banco. O servidor faz um por dia; "npm run backup" faz um na hora.
// A cópia é feita pelo próprio SQLite (pode rodar com o sistema em uso), conferida e só então
// enviada para a pasta de destino, que pode ser outro disco ou uma pasta de rede.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const cfg = require('../config');
const { workDateOf, localTimeOf } = require('./time');
const { audit } = require('./audit');

const HOUR = 60 * 60 * 1000;
const prefixOf = (dbPath) => path.basename(dbPath, path.extname(dbPath));

// Só as cópias diárias deste banco. As manuais têm horário no nome e nunca são apagadas.
function dailyBackups(dir, dbPath) {
  const prefix = `${prefixOf(dbPath)}-`;
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}\.db$/.test(f.slice(prefix.length)))
    .sort();
}

async function createBackup(db, { dir, file, dbPath }) {
  fs.mkdirSync(dir, { recursive: true });
  const local = `${dbPath}.backup-${process.pid}.tmp`;
  const partial = path.join(dir, `${file}.partial`);
  try {
    await db.backup(local);
    const copy = new Database(local);
    try {
      copy.pragma('journal_mode = DELETE'); // deixa tudo em um arquivo só, sem -wal/-shm
      const result = copy.pragma('integrity_check', { simple: true });
      if (result !== 'ok') throw new Error(`A cópia falhou na verificação: ${result}`);
    } finally { copy.close(); }
    // Nome definitivo só no fim: se a rede cair no meio, não sobra um backup pela metade parecendo bom.
    fs.copyFileSync(local, partial);
    fs.renameSync(partial, path.join(dir, file));
  } finally {
    for (const f of [local, `${local}-wal`, `${local}-shm`, `${local}-journal`, partial]) fs.rmSync(f, { force: true });
  }
  return path.join(dir, file);
}

// Faz a cópia do dia, se ainda não existir. Devolve o caminho, ou null se já havia.
async function dailyBackup(db, { dir = cfg.backupDir, keep = cfg.backupKeep, dbPath = cfg.dbPath, now = new Date() } = {}) {
  const file = `${prefixOf(dbPath)}-${workDateOf(now)}.db`;
  if (fs.existsSync(path.join(dir, file))) return null;
  const saved = await createBackup(db, { dir, file, dbPath });
  // Mantém as `keep` cópias mais recentes (por quantidade, não por data: se o sistema
  // ficar meses parado, as cópias antigas não somem de uma vez).
  for (const old of dailyBackups(dir, dbPath).slice(0, -keep)) fs.rmSync(path.join(dir, old), { force: true });
  return saved;
}

function manualBackup(db, { dir = cfg.backupDir, dbPath = cfg.dbPath, now = new Date() } = {}) {
  const time = localTimeOf(now.toISOString()).replace(/:/g, '');
  return createBackup(db, { dir, file: `${prefixOf(dbPath)}-${workDateOf(now)}-${time}.db`, dbPath });
}

const SYSTEM = { id: null, name: 'Sistema' };
let running = null;  // verificação em andamento (compartilhada, para não rodar duas ao mesmo tempo)
let failure = null;  // { since, message } enquanto a última tentativa tiver falhado
let auditedOn = null;

// Explica a falha para o gestor. O erro técnico completo fica na auditoria.
function explain(e) {
  if (['ENOENT', 'ENOTDIR', 'EEXIST', 'EIO', 'ENODEV', 'ENXIO', 'UNKNOWN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(e.code)) return 'A pasta de backup não está acessível. Confira se o disco ou a rede está conectado.';
  if (['EACCES', 'EPERM', 'EROFS'].includes(e.code)) return 'O sistema não tem permissão para gravar na pasta de backup.';
  if (['ENOSPC', 'SQLITE_FULL'].includes(e.code)) return 'Não há espaço livre no disco.';
  return 'Veja o motivo na Auditoria, em "Falha no backup".';
}

// Garante a cópia de hoje. Não lança erro: o resultado fica em backupStatus().
function checkBackup(db, user = SYSTEM) {
  running ??= (async () => {
    try {
      const file = await dailyBackup(db);
      failure = null;
      if (file) {
        console.log(`Backup criado: ${file}`);
        audit(db, { user, action: 'BACKUP_CRIADO', details: { file } });
      }
    } catch (e) {
      console.error(`FALHA NO BACKUP (nova tentativa em 1 hora): ${e.message}`);
      failure = { since: failure?.since || new Date().toISOString(), message: explain(e) };
      const today = workDateOf(new Date());
      if (auditedOn !== today) { // uma linha por dia na auditoria, não uma por tentativa
        auditedOn = today;
        audit(db, { user, action: 'BACKUP_FALHOU', details: { error: e.message } });
      }
    } finally { running = null; }
  })();
  return running;
}

// Para o alerta do gestor: null se está tudo certo. Não acessa a pasta de destino, que pode ser uma rede lenta.
function backupStatus(db) {
  if (!failure) return null;
  const last = db.prepare("SELECT at FROM audit_log WHERE action = 'BACKUP_CRIADO' ORDER BY id DESC LIMIT 1").get();
  return { ...failure, last_at: last ? last.at : null };
}

// Confere ao iniciar e a cada hora: cobre a virada do dia e tenta de novo se algo falhou.
function scheduleBackups(db) {
  setInterval(() => checkBackup(db), HOUR).unref();
  return checkBackup(db);
}

module.exports = { dailyBackup, manualBackup, checkBackup, backupStatus, scheduleBackups };

// Execução direta: npm run backup
if (require.main === module) {
  if (!fs.existsSync(cfg.dbPath)) {
    console.error(`Erro: não há banco em ${cfg.dbPath}. Confira a variável DB_PATH.`);
    process.exitCode = 1;
  } else {
    const db = require('../db/database');
    manualBackup(db).then((file) => {
      audit(db, { user: { id: null, name: 'Linha de comando' }, action: 'BACKUP_CRIADO', details: { file } });
      console.log(`Backup criado: ${file}`);
    }).catch((e) => { console.error(`Erro: ${e.message}`); process.exitCode = 1; });
  }
}
