const cfg = require('./config');
const db = require('./db/database');
const { seed, hasExampleUsers } = require('./db/seed');
const { scheduleBackups } = require('./lib/backup');
const { createApp } = require('./app');

cfg.jwtSecret; // gera ou confere o segredo agora: se houver problema, o servidor nem sobe

if (cfg.autoSeed && seed(db)) {
  console.log('Banco vazio: usuários e dados de exemplo criados (veja o README).');
}

if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  console.warn('ATENÇÃO: nenhum usuário cadastrado. Crie o gestor com: npm run gestor');
}
if (hasExampleUsers(db)) {
  console.warn('ATENÇÃO: este banco tem usuários de exemplo, com senhas públicas. Use só para teste (veja "Uso real" no README).');
}

createApp().listen(cfg.port, () => {
  console.log(`API de ponto rodando em http://localhost:${cfg.port}  (fuso: ${cfg.timezone})`);
  scheduleBackups(db);
});
