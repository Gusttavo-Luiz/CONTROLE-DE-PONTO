// Erro com status HTTP. Lançado nas rotas e convertido em JSON pelo handler em app.js.
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
module.exports = { HttpError };
