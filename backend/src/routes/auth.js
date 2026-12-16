// Login, "quem sou eu" e troca da própria senha.
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cfg = require('../config');
const db = require('../db/database');
const { audit } = require('../lib/audit');
const { HttpError } = require('../lib/errors');
const { requireSession } = require('../middleware/auth');
const { checkNewPassword } = require('../lib/password');
const { refuseIfBlocked, byAccount, byIp, byUser, accountKey } = require('../lib/rateLimit');

const router = express.Router();

// Comparado quando o e-mail não existe, para a resposta levar o mesmo tempo e não revelar quem tem cadastro.
const DUMMY_HASH = bcrypt.hashSync('sem-usuario', 10);

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, must_change_password: Boolean(u.must_change_password) });
// "v" amarra o token à versão da sessão: trocar a senha invalida os tokens antigos.
const newToken = (u) => jwt.sign({ sub: u.id, v: u.session_version }, cfg.jwtSecret, { expiresIn: '8h' });

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') throw new HttpError(400, 'Informe e-mail e senha');

  const key = accountKey(email, req.ip);
  const wait = () => Math.max(byAccount.blockedFor(key), byIp.blockedFor(req.ip));
  refuseIfBlocked(res, wait()); // antes de conferir a senha: bloqueado é bloqueado, mesmo se ela estiver certa

  const user = db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(email.trim());
  const matches = bcrypt.compareSync(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !matches) {
    audit(db, { user, action: 'LOGIN_FALHA', details: { email: email.trim() }, ip: req.ip });
    const accountBlocked = byAccount.fail(key);
    const ipBlocked = byIp.fail(req.ip);
    if (accountBlocked || ipBlocked) {
      audit(db, { user, action: 'LOGIN_BLOQUEADO', details: { email: email.trim(), scope: ipBlocked ? 'ip' : 'conta' }, ip: req.ip });
    }
    refuseIfBlocked(res, wait());
    throw new HttpError(401, 'E-mail ou senha inválidos');
  }

  byAccount.clear(key);
  audit(db, { user, action: 'LOGIN', ip: req.ip });
  res.json({ token: newToken(user), user: publicUser(user) });
});

router.get('/me', requireSession, (req, res) => res.json({ user: publicUser(req.user) }));

// Troca da própria senha. Senha atual errada é 400 (e não 401) porque a sessão continua válida.
router.post('/password', requireSession, (req, res) => {
  const { current_password, new_password } = req.body || {};
  refuseIfBlocked(res, byUser.blockedFor(req.user.id));
  const { password_hash } = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (typeof current_password !== 'string' || !bcrypt.compareSync(current_password, password_hash)) {
    if (byUser.fail(req.user.id)) audit(db, { user: req.user, action: 'TROCA_SENHA_BLOQUEADA', entity: 'user', entityId: req.user.id, ip: req.ip });
    refuseIfBlocked(res, byUser.blockedFor(req.user.id));
    throw new HttpError(400, 'A senha atual está incorreta');
  }
  byUser.clear(req.user.id);
  checkNewPassword(new_password);
  if (new_password === current_password) throw new HttpError(400, 'A nova senha deve ser diferente da atual');

  const hash = bcrypt.hashSync(new_password, 10);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, session_version = session_version + 1 WHERE id = ?')
      .run(hash, req.user.id);
    audit(db, { user: req.user, action: 'SENHA_ALTERADA', entity: 'user', entityId: req.user.id, ip: req.ip });
  })();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ token: newToken(user), user: publicUser(user) });
});

module.exports = router;
