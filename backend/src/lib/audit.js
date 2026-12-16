// Trilha de auditoria: uma linha por ação relevante, sempre com usuário e data/hora do servidor.
// Chamada dentro da mesma transação da ação, então "ação feita" e "ação registrada" andam juntas.
function audit(db, { user, action, entity = null, entityId = null, details = null, ip = null, at = new Date().toISOString() }) {
  db.prepare(
    `INSERT INTO audit_log (at, user_id, user_name, action, entity, entity_id, details, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(at, user ? user.id : null, user ? user.name : null, action, entity, entityId,
        details ? JSON.stringify(details) : null, ip);
}
module.exports = { audit };
