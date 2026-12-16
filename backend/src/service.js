// Sobe o servidor sem janela (início automático): tudo que iria para o terminal vai para um arquivo de log.
// "node src/service.js --check" só confere se está tudo pronto e responde em JSON (usado por scripts/servico.ps1).
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const logFile = path.join(path.dirname(cfg.dbPath), 'servidor.log');
const MAX_LOG = 5 * 1024 * 1024;

if (process.argv.includes('--check')) {
  const db = require('./db/database');
  const { hasExampleUsers } = require('./db/seed');
  console.log(JSON.stringify({
    port: cfg.port, dbPath: cfg.dbPath, backupDir: cfg.backupDir, logFile,
    hasManager: Boolean(db.prepare("SELECT 1 FROM users WHERE role = 'gestor' AND active = 1 LIMIT 1").get()),
    hasExampleUsers: hasExampleUsers(db),
  }));
} else {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG) fs.renameSync(logFile, `${logFile}.antigo`);

  const { format } = require('util');
  // Gravação síncrona: a mensagem de um erro fatal chega ao arquivo antes de o processo encerrar.
  const write = (...args) => fs.appendFileSync(logFile, `[${new Date().toLocaleString('pt-BR', { timeZone: cfg.timezone })}] ${format(...args)}\n`);
  console.log = console.warn = console.error = write;
  process.on('uncaughtException', (e) => { write('ERRO FATAL:', e); process.exit(1); });

  require('./server');
}
