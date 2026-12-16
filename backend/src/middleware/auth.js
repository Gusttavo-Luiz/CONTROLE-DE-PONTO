// Autenticação por token JWT (header "Authorization: Bearer <token>") e checagem de perfil.
const jwt = require('jsonwebtoken');
const cfg = require('../config');
const db = require('../db/database');
const { HttpError } = require('../lib/errors');

// Só confere a sessão. Use nas rotas que precisam funcionar com senha provisória.
function requireSession(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'Não autenticado');

  let payload;
  try {
    payload = jwt.verify(token, cfg.jwtSecret);
  } catch {
    throw new HttpError(401, 'Sessão inválida ou expirada');
  }
  // Busca o usuário a cada requisição: se for desativado, perde o acesso na hora.
  const user = db.prepare(
    'SELECT id, name, email, role, must_change_password, session_version FROM users WHERE id = ? AND active = 1'
  ).get(payload.sub);
  if (!user) throw new HttpError(401, 'Usuário inativo ou inexistente');
  if ((payload.v || 0) !== user.session_version) throw new HttpError(401, 'Sessão encerrada. Entre novamente.');
  req.user = user;
  next();
}

// Sessão válida e senha definitiva.
function requireAuth(req, res, next) {
  requireSession(req, res, () => {
    if (req.user.must_change_password) throw new HttpError(403, 'Troque a senha provisória para continuar');
    next();
  });
}

const requireRole = (role) => (req, res, next) => {
  if (req.user.role !== role) throw new HttpError(403, 'Acesso não permitido para o seu perfil');
  next();
};

module.exports = { requireSession, requireAuth, requireRole };
