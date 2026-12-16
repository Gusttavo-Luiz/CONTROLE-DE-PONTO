// Segredo que assina os tokens de sessão. Quem o conhece consegue entrar como qualquer usuário,
// por isso ele nunca fica no código: vem de JWT_SECRET ou de um arquivo gerado na primeira execução.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIN = 32;
const generate = () => crypto.randomBytes(48).toString('base64url');
const secretPath = (dbPath) => path.join(path.dirname(dbPath), 'jwt-secret');

function loadSecret(dbPath, fromEnv) {
  if (fromEnv) {
    if (fromEnv.length < MIN) throw new Error(`JWT_SECRET precisa ter pelo menos ${MIN} caracteres. Remova a variável para o sistema gerar um.`);
    return fromEnv;
  }
  if (dbPath === ':memory:') return generate(); // testes

  const file = secretPath(dbPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    // "wx" só cria se não existir, então nunca sobrescreve um segredo em uso.
    fs.writeFileSync(file, generate(), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  const secret = fs.readFileSync(file, 'utf8').trim();
  if (secret.length < MIN) throw new Error(`O arquivo ${file} está vazio ou danificado. Apague-o para gerar outro (todos precisarão entrar de novo).`);
  return secret;
}

module.exports = { loadSecret, secretPath };
