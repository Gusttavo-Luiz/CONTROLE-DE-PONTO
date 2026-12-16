// Cria um gestor, ou gera nova senha para um gestor que já existe.
// Uso:  npm run gestor                              (pergunta nome e e-mail)
//       npm run gestor "Nome Completo" email@x.com  (sem perguntas; não redefine senha)
// Em um banco novo, use ANTES do primeiro "npm start": com um usuário cadastrado, os dados de exemplo não são criados.
const bcrypt = require('bcryptjs');
const { readName, readEmail } = require('../lib/userFields');
const { temporaryPassword } = require('../lib/password');
const { audit } = require('../lib/audit');
const { hasExampleUsers } = require('./seed');

const CLI = { id: null, name: 'Linha de comando' }; // aparece assim na auditoria

function refuseExampleDb(db) {
  if (hasExampleUsers(db)) {
    throw new Error('Este banco tem os usuários de exemplo, com senhas públicas. Para uso real, aponte DB_PATH para um arquivo novo (veja "Uso real" no README).');
  }
}

const findByEmail = (db, email) => db.prepare('SELECT id, name, role, active FROM users WHERE email = ?').get(readEmail(email));

function createManager(db, input) {
  refuseExampleDb(db);
  const name = readName(input.name);
  const email = readEmail(input.email);
  const password = temporaryPassword();
  const hash = bcrypt.hashSync(password, 10);
  db.transaction(() => {
    if (findByEmail(db, email)) throw new Error('Já existe um usuário com este e-mail.');
    const at = new Date().toISOString();
    const { lastInsertRowid } = db.prepare(
      "INSERT INTO users (name, email, password_hash, role, must_change_password, created_at) VALUES (?, ?, ?, 'gestor', 1, ?)"
    ).run(name, email, hash, at);
    audit(db, { user: CLI, action: 'GESTOR_CRIADO', entity: 'user', entityId: lastInsertRowid, details: { name, email }, at });
  })();
  return { name, email, password };
}

// Para o gestor que esqueceu a senha: pela tela, só outra pessoa já logada conseguiria ajudar.
function resetManagerPassword(db, emailInput) {
  refuseExampleDb(db);
  const email = readEmail(emailInput);
  const user = findByEmail(db, email);
  if (!user || user.role !== 'gestor') throw new Error('Nenhum gestor com este e-mail.');
  const password = temporaryPassword();
  const hash = bcrypt.hashSync(password, 10);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, session_version = session_version + 1 WHERE id = ?').run(hash, user.id);
    audit(db, { user: CLI, action: 'SENHA_REDEFINIDA', entity: 'user', entityId: user.id, details: { employee_id: user.id, name: user.name } });
  })();
  return { name: user.name, email, password };
}

module.exports = { createManager, resetManagerPassword };

async function main() {
  const db = require('./database');
  refuseExampleDb(db);
  let [name, email] = process.argv.slice(2);
  let result;
  if (name && email) {
    result = createManager(db, { name, email });
  } else {
    const rl = require('readline/promises').createInterface({ input: process.stdin, output: process.stdout });
    try {
      email = readEmail(await rl.question('E-mail do gestor: '));
      const existing = findByEmail(db, email);
      if (existing?.role === 'gestor') {
        const answer = await rl.question(`${existing.name} já é gestor. Gerar uma nova senha provisória? (s/n) `);
        if (!/^s(im)?$/i.test(answer.trim())) { console.log('Nada foi alterado.'); return; }
        result = resetManagerPassword(db, email);
      } else if (existing) {
        throw new Error('Este e-mail é de um funcionário. Use outro para o gestor.');
      } else {
        result = createManager(db, { name: await rl.question('Nome completo: '), email });
      }
    } finally { rl.close(); }
  }
  console.log(`\nGestor:           ${result.name}\nE-mail:           ${result.email}\nSenha provisória: ${result.password}`);
  console.log('\nAnote agora: a senha não será mostrada de novo e precisa ser trocada no primeiro acesso.');
}

if (require.main === module) main().catch((e) => { console.error(`Erro: ${e.message}`); process.exitCode = 1; });
