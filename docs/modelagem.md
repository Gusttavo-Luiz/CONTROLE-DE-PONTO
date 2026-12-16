# Modelagem do banco

```mermaid
erDiagram
  users ||--o{ time_records : "marca"
  users ||--o{ adjustment_requests : "solicita"
  users ||--o{ adjustment_requests : "decide (reviewed_by)"
  time_records ||--o| adjustment_requests : "corrigida por (target_record_id)"
  users ||--o{ audit_log : "gera"
  users ||--o{ schedules : "tem jornada"
  users |o--o{ days_off : "ausente (NULL = todos)"

  users {
    int id PK
    text name
    text email UK
    text password_hash
    text role "funcionario | gestor"
    int active "0 = desativado"
    int must_change_password "1 = senha provisória"
    int session_version "aumenta para encerrar sessões"
    text created_at
  }
  time_records {
    int id PK
    int user_id FK
    text type "entrada | saida_intervalo | volta_intervalo | saida"
    text recorded_at "UTC, hora do servidor"
    text work_date "AAAA-MM-DD no fuso da empresa"
    text receipt_code UK
  }
  adjustment_requests {
    int id PK
    int user_id FK
    text work_date
    text punch_type
    text new_recorded_at "horário solicitado (UTC)"
    int target_record_id FK "NULL = marcação esquecida"
    text justification
    text status "pendente | aprovado | rejeitado"
    int reviewed_by FK
    text review_note
  }
  schedules {
    int id PK
    int user_id FK
    text valid_from UK "com user_id; vale até a próxima"
    text start "HH:MM"
    text break_start "NULL = sem intervalo"
    text break_end
    text end
    text weekdays "0 (dom) a 6 (sáb); vazio = sem dias"
  }
  days_off {
    int id PK
    int user_id FK "NULL = todos"
    text from_date
    text to_date
    text reason "feriado | ferias | atestado | abono | compensacao"
    text note
  }
  audit_log {
    int id PK
    text at "UTC, hora do servidor"
    int user_id FK
    text action
    text entity
    int entity_id
    text details "JSON"
  }
```

## Decisões

- **Hora do servidor.** `recorded_at` é gerado no backend (`new Date()`); a API ignora qualquer horário enviado pelo app. O app exibe o relógio a partir de `server_time`.
- **Imutabilidade no banco.** Triggers do SQLite recusam `UPDATE`/`DELETE` em `time_records` e `audit_log`. Solicitações de ajuste só saem de `pendente` uma vez e os dados do pedido não mudam.
- **Ajuste não sobrescreve.** A marcação original fica intacta. Aprovado, o ajuste entra no espelho no lugar do original (que continua visível, marcado como substituído). Sem `target_record_id` é uma inclusão de marcação esquecida.
- **Uma marcação por tipo por dia** (`UNIQUE (user_id, work_date, type)`), sempre na ordem entrada → saída p/ intervalo → volta → saída.
- **Esquecer não trava o dia.** A próxima marcação é calculada a partir do que já vale (originais + ajustes aprovados), em `punchOptions()`. Dá para pular marcações, desde que o pedido liste em `skip` as que ficam faltando; a auditoria guarda essa lista em `skipped`. Um pedido de inclusão não pode ser aprovado se a marcação foi registrada depois dele.
- **Funcionário não é apagado.** `active = 0` tira o acesso, e as marcações continuam no espelho, nas exportações e na auditoria. O e-mail segue reservado.
- **Senha provisória.** Com `must_change_password = 1`, a API só libera `/api/auth/me` e `/api/auth/password`. O banco guarda apenas o hash, e a auditoria nunca registra a senha.
- **Gestor criado fora da tela.** `npm run gestor` grava direto no banco, então exige acesso ao servidor. Na auditoria, a ação aparece como "Linha de comando", sem `user_id`.
- **Encerramento de sessões.** O token leva o `session_version` do usuário. Trocar ou redefinir a senha e desativar o funcionário aumentam esse número, e os tokens antigos deixam de valer.
- **Segredo das sessões fora do código e do banco.** Fica no arquivo `jwt-secret`, ao lado do banco, ou em `JWT_SECRET`. Não há valor padrão: sem um segredo válido, o servidor não sobe.
- **Limite de tentativas fora do banco.** As contagens ficam em memória (`lib/rateLimit.js`), por e-mail + IP, para que ninguém trave a conta de outra pessoa errando a senha dela. Só o bloqueio vai para a auditoria (`LOGIN_BLOQUEADO`, `TROCA_SENHA_BLOQUEADA`).
- **Backup pelo próprio SQLite.** `lib/backup.js` usa a cópia online do SQLite, porque copiar o arquivo `.db` com o sistema em uso deixaria de fora o que está no `-wal`. A cópia passa por `integrity_check` e só recebe o nome definitivo no fim. A limpeza é por quantidade (`BACKUP_KEEP`) e só roda depois de uma cópia bem-sucedida.
- **Alerta de backup em memória.** O resultado da última tentativa fica em `lib/backup.js`, e o servidor confere de novo ao iniciar, então nada se perde em um reinício. A tela Hoje lê esse resultado, e não a pasta de destino: uma rede fora do ar poderia travar o servidor a cada atualização. A data da última cópia vem da auditoria.
- **Jornada versionada.** `schedules` guarda uma linha por mudança, com `valid_from`. Definir uma jornada remove as que começariam depois dela, e a auditoria descreve as substituídas. O saldo de cada dia usa a jornada daquele dia. Desativar grava uma jornada sem dias a partir do dia seguinte, para não acumular faltas; reativar retoma a última.
- **Saldo e banco não são gravados.** São calculados a cada consulta, a partir das marcações, ajustes, jornadas e ausências. Assim, aprovar um ajuste ou lançar um feriado corrige o passado sem reprocessar nada.
- **Situação de hoje também é calculada.** `lib/today.js` usa as mesmas marcações, jornadas e ausências do espelho, com a hora do servidor. Não há tabela nem coluna de "presença".
- **Feriado nacional não é gravado.** `lib/holidays.js` calcula as datas (a Sexta-feira Santa sai da Páscoa), e `listDaysOff()` as junta aos lançamentos de `days_off`. Por isso vale também para meses passados, sem carga anual. Ordem de prioridade no dia: lançamento da pessoa, lançamento geral, feriado nacional; a exceção é a folga do banco, que cede para o feriado.
- **PDF não é arquivado.** `lib/timesheetPdf.js` monta o arquivo a cada pedido, com os dados do momento. Um ajuste aprovado ou uma jornada alterada depois muda o próximo PDF do mesmo período; a cópia assinada é a que vale como registro do que foi conferido.
- **Ausência pode ser removida.** A auditoria guarda a descrição do que foi lançado e removido.
- **Bancos antigos.** `db/database.js` acrescenta as colunas que faltam ao abrir o banco, sem perder dados.
- **Auditoria na mesma transação** da ação: se a ação grava, o log grava.
- **Datas.** UTC no banco; `work_date` e a exibição usam o fuso da empresa (`COMPANY_TZ`).
