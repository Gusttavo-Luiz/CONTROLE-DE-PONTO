// Regras de senha e geração de senha provisória.
const crypto = require('crypto');
const { HttpError } = require('./errors');

const MIN = 8;
const MAX_BYTES = 72; // o bcrypt ignora o que passa de 72 bytes

function checkNewPassword(password) {
  if (typeof password !== 'string' || password.length < MIN) throw new HttpError(400, `A nova senha deve ter pelo menos ${MIN} caracteres`);
  if (Buffer.byteLength(password) > MAX_BYTES) throw new HttpError(400, 'A nova senha é longa demais');
}

// Sem caracteres que se confundem (0/O, 1/l/I), porque a senha costuma ser ditada ou copiada à mão.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
const temporaryPassword = () => Array.from({ length: 10 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');

module.exports = { checkNewPassword, temporaryPassword };
