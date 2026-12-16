-- ============================================================
-- Modelagem do banco (SQLite)
-- Regra de ouro: marcações e auditoria NUNCA mudam. Triggers abaixo
-- bloqueiam UPDATE/DELETE direto no banco, não só na API.
-- Todos os horários são guardados em UTC (ISO 8601) e vêm do servidor.
-- ============================================================

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('funcionario', 'gestor')),
  active        INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0, -- 1 = senha provisória, troca obrigatória
  session_version      INTEGER NOT NULL DEFAULT 0, -- aumenta para derrubar as sessões abertas
  created_at    TEXT NOT NULL
);

-- Marcações originais. Uma por tipo por dia, sempre na ordem:
-- entrada -> saida_intervalo -> volta_intervalo -> saida
CREATE TABLE IF NOT EXISTS time_records (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  type         TEXT NOT NULL CHECK (type IN ('entrada','saida_intervalo','volta_intervalo','saida')),
  recorded_at  TEXT NOT NULL,            -- instante exato (UTC), definido pelo servidor
  work_date    TEXT NOT NULL,            -- AAAA-MM-DD no fuso da empresa
  receipt_code TEXT NOT NULL UNIQUE,     -- código do comprovante
  UNIQUE (user_id, work_date, type)
);
CREATE INDEX IF NOT EXISTS idx_records_user_date ON time_records (user_id, work_date);

-- Solicitações de ajuste. O registro original nunca é alterado:
--  * target_record_id preenchido -> corrige o horário de uma marcação existente
--  * target_record_id NULL       -> inclui uma marcação esquecida
-- Se aprovada, o espelho de ponto passa a usar o horário ajustado e
-- mostra o original ao lado.
CREATE TABLE IF NOT EXISTS adjustment_requests (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  work_date        TEXT NOT NULL,
  punch_type       TEXT NOT NULL CHECK (punch_type IN ('entrada','saida_intervalo','volta_intervalo','saida')),
  new_recorded_at  TEXT NOT NULL,        -- horário solicitado (UTC)
  target_record_id INTEGER REFERENCES time_records(id),
  justification    TEXT NOT NULL CHECK (length(trim(justification)) >= 10),
  status           TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','aprovado','rejeitado')),
  created_at       TEXT NOT NULL,
  reviewed_by      INTEGER REFERENCES users(id),
  reviewed_at      TEXT,
  review_note      TEXT
);
CREATE INDEX IF NOT EXISTS idx_adj_status ON adjustment_requests (status);
CREATE INDEX IF NOT EXISTS idx_adj_user_date ON adjustment_requests (user_id, work_date);

-- Jornada prevista, versionada: cada linha vale de valid_from até a próxima do mesmo funcionário.
-- weekdays: dígitos de 0 (domingo) a 6 (sábado); vazio = sem dias previstos (funcionário desativado).
CREATE TABLE IF NOT EXISTS schedules (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  valid_from  TEXT NOT NULL,             -- AAAA-MM-DD
  start       TEXT NOT NULL,             -- HH:MM, hora local da empresa
  break_start TEXT,                      -- NULL = jornada sem intervalo
  break_end   TEXT,
  end         TEXT NOT NULL,
  weekdays    TEXT NOT NULL,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL,
  UNIQUE (user_id, valid_from)
);

-- Feriados e ausências justificadas. user_id NULL = vale para todos.
CREATE TABLE IF NOT EXISTS days_off (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id),
  from_date  TEXT NOT NULL,
  to_date    TEXT NOT NULL,
  reason     TEXT NOT NULL CHECK (reason IN ('feriado','ferias','atestado','abono','compensacao')),
  note       TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_days_off_dates ON days_off (from_date, to_date);

-- Trilha de auditoria (somente inserção).
CREATE TABLE IF NOT EXISTS audit_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,               -- data/hora do servidor (UTC)
  user_id   INTEGER REFERENCES users(id),-- NULL em tentativas de login com e-mail inexistente
  user_name TEXT,
  action    TEXT NOT NULL,               -- ex.: PONTO_REGISTRADO, AJUSTE_APROVADO
  entity    TEXT,                        -- time_record | adjustment_request | ...
  entity_id INTEGER,
  details   TEXT,                        -- JSON com o contexto da ação
  ip        TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log (at);

-- ---------- Imutabilidade ----------
CREATE TRIGGER IF NOT EXISTS time_records_no_update BEFORE UPDATE ON time_records
BEGIN SELECT RAISE(ABORT, 'Marcações são imutáveis: use uma solicitação de ajuste'); END;

CREATE TRIGGER IF NOT EXISTS time_records_no_delete BEFORE DELETE ON time_records
BEGIN SELECT RAISE(ABORT, 'Marcações não podem ser apagadas'); END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'A trilha de auditoria é imutável'); END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'A trilha de auditoria não pode ser apagada'); END;

-- Solicitações: só mudam de "pendente" para decidida, uma única vez,
-- e os dados do pedido não podem ser editados.
CREATE TRIGGER IF NOT EXISTS adj_no_delete BEFORE DELETE ON adjustment_requests
BEGIN SELECT RAISE(ABORT, 'Solicitações de ajuste não podem ser apagadas'); END;

CREATE TRIGGER IF NOT EXISTS adj_decided_is_final BEFORE UPDATE ON adjustment_requests
WHEN OLD.status <> 'pendente'
BEGIN SELECT RAISE(ABORT, 'Solicitação já decidida não pode ser alterada'); END;

CREATE TRIGGER IF NOT EXISTS adj_request_data_is_fixed BEFORE UPDATE ON adjustment_requests
WHEN NEW.user_id <> OLD.user_id OR NEW.work_date <> OLD.work_date
  OR NEW.punch_type <> OLD.punch_type OR NEW.new_recorded_at <> OLD.new_recorded_at
  OR NEW.justification <> OLD.justification
  OR IFNULL(NEW.target_record_id, 0) <> IFNULL(OLD.target_record_id, 0)
BEGIN SELECT RAISE(ABORT, 'Os dados da solicitação não podem ser editados'); END;
