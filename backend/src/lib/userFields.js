// Validação de nome e e-mail, usada no cadastro de funcionários e na criação de gestores.
const { HttpError } = require('./errors');

function readName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 100) throw new HttpError(400, 'O nome deve ter entre 2 e 100 caracteres');
  return name;
}

function readEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'E-mail inválido');
  return email;
}

module.exports = { readName, readEmail };
