// Abre o SQLite (arquivo local) e garante que o schema existe.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const cfg = require('../config');

if (cfg.dbPath !== ':memory:') fs.mkdirSync(path.dirname(cfg.dbPath), { recursive: true });

const db = new Database(cfg.dbPath);
db.pragma('foreign_keys = ON');
if (cfg.dbPath !== ':memory:') db.pragma('journal_mode = WAL');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// Bancos criados antes do cadastro de funcionários não têm estas colunas.
const columns = db.pragma('table_info(users)').map((c) => c.name);
for (const name of ['must_change_password', 'session_version']) {
  if (!columns.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
}
require('../lib/schedule').ensureSchedules(db); // quem já existia recebe a jornada padrão

module.exports = db;
