// Monta o app Express (separado do server.js para facilitar os testes).
const path = require('path');
const express = require('express');
const cfg = require('./config');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy); // define de onde vem o req.ip (auditoria e limite de tentativas)
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }); // dados de ponto não ficam em cache
  app.use(express.json({ limit: '10kb' }));

  app.get('/api/health', (req, res) => res.json({ ok: true, server_time: new Date().toISOString() }));
  // Público: o app precisa do fuso para mostrar o relógio da empresa.
  app.get('/api/config', (req, res) => res.json({
    company: cfg.companyName, timezone: cfg.timezone, server_time: new Date().toISOString(),
  }));
  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/punches', require('./routes/punches'));
  app.use('/api/adjustments', require('./routes/adjustments'));
  app.use('/api/manager/days-off', require('./routes/daysOff'));
  app.use('/api/manager/employees', require('./routes/employees'));
  app.use('/api/manager', require('./routes/manager'));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada' }));

  // Frontend (PWA).
  app.use(express.static(path.join(__dirname, '..', '..', 'frontend')));

  // Todo erro vira JSON { error }. Erros 5xx não vazam detalhes.
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Erro interno do servidor' : err.message });
  });
  return app;
}

module.exports = { createApp };
