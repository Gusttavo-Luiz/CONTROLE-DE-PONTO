// Configuração central. Vem do arquivo backend/.env (modelo: .env.example) ou de variáveis de ambiente,
// que têm prioridade sobre o arquivo.
const fs = require('fs');
const path = require('path');
const { loadSecret } = require('./lib/secret');

// Os testes não leem o .env, para nunca dependerem da configuração real.
const envFile = path.join(__dirname, '..', '.env');
if (!process.env.NODE_TEST_CONTEXT && fs.existsSync(envFile)) process.loadEnvFile(envFile);

// Aceita %LOCALAPPDATA% e similares nos caminhos, como o Windows.
const expand = (value) => value && value.replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all);

let secret;
const dbPath = expand(process.env.DB_PATH) || path.join(__dirname, '..', 'data', 'ponto.db');

module.exports = {
  port: Number(process.env.PORT) || 3000,
  dbPath,
  // Cópias diárias do banco. O ideal é apontar para outro disco ou uma pasta de rede.
  backupDir: path.resolve(expand(process.env.BACKUP_DIR) || path.join(path.dirname(dbPath), 'backups')),
  backupKeep: Math.max(1, Math.floor(Number(process.env.BACKUP_KEEP)) || 30),
  // Lido só quando alguém precisa dele (o reset do banco, por exemplo, não precisa).
  get jwtSecret() { return (secret ??= loadSecret(this.dbPath, process.env.JWT_SECRET)); },
  // Fuso da empresa: define a "data da jornada" (work_date) e como as horas são exibidas.
  timezone: process.env.COMPANY_TZ || 'America/Sao_Paulo',
  companyName: process.env.COMPANY_NAME || 'Cravora',
  // Quantos proxies (nginx, Caddy...) ficam na frente do app. Com 0, o cabeçalho X-Forwarded-For é ignorado.
  trustProxy: Number(process.env.TRUST_PROXY) || 0,
  // Na primeira execução, cria os usuários e dados de exemplo.
  autoSeed: process.env.AUTO_SEED !== 'false',
};
