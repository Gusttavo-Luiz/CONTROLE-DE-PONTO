# Controle de Ponto — registro de ponto interno (protótipo)

Protótipo para teste, com foco em simplicidade. **Etapa 1:** banco de dados + API. **Etapa 2:** frontend (PWA). As duas estão prontas.

**Stack:** Node.js 20.12+ · Express · SQLite (`better-sqlite3`) · JWT · bcryptjs · PDFKit · HTML, CSS e JavaScript puros no frontend (sem etapa de build).

## Como rodar

```bash
cd backend
npm install
npm start          # http://localhost:3000  (cria o banco e os dados de exemplo na 1ª vez)
npm run servico    # início automático no Windows
npm run gestor     # cria um gestor real (veja "Uso real")
npm run backup     # faz uma cópia do banco na hora (a diária é automática)
npm test           # testes da API (banco em memória)
npm run reset      # apaga o banco (e as sessões) e recria os dados de exemplo; pare o servidor antes
```

Abra http://localhost:3000 e entre com um dos usuários abaixo.

## Usuários de exemplo

| Perfil | E-mail | Senha |
|---|---|---|
| Gestor | gestor@empresa.test | gestor123 |
| Funcionário | ana@empresa.test | senha123 |
| Funcionário | bruno@empresa.test | senha123 |
| Funcionário | carla@empresa.test | senha123 |

O exemplo traz 3 dias úteis de histórico e 1 solicitação de ajuste pendente (Bruno esqueceu a saída), para o gestor testar a aprovação.

## Uso real (sem dados de exemplo)

As senhas acima são públicas. Para usar com pessoas de verdade, configure o sistema e crie o gestor **antes** do primeiro `npm start`. No PowerShell:

```powershell
cd backend
Copy-Item .env.example .env
notepad .env               # nome da empresa, porta, banco e pasta de backup
npm run gestor             # pergunta e-mail e nome, e mostra a senha provisória uma única vez
npm run servico instalar   # liga o servidor e o início automático
```

- O `.env` vale para todos os comandos (`start`, `gestor`, `backup`, `servico`). Uma variável definida na janela do PowerShell tem prioridade sobre ele.
- O comando `gestor` se recusa a rodar em um banco com usuários de exemplo, e o servidor avisa ao iniciar com um deles.
- Para criar outros gestores, rode `npm run gestor` de novo. Se um gestor esqueceu a senha, informe o e-mail dele e o comando oferece gerar outra.

Leia também as limitações no fim deste arquivo.

## Demonstração na internet (Render)

O arquivo `render.yaml` publica uma demonstração gratuita no [Render](https://render.com), com HTTPS:

1. Entre em https://dashboard.render.com com a conta do GitHub.
2. Clique em **New** e em **Blueprint**, e autorize o Render a acessar o repositório `CONTROLE-DE-PONTO`.
3. Escolha o repositório e confirme: as opções já vêm do `render.yaml`.
4. Quando terminar, o endereço público aparece no painel, no formato `https://controle-de-ponto-xxxx.onrender.com`.

- **Só para demonstração, nunca com dados reais.** O banco começa com os usuários de exemplo, e as senhas deles são fáceis de adivinhar: qualquer pessoa com o link pode entrar, inclusive como gestor.
- **Os dados somem.** O disco do plano gratuito é temporário: marcações, cadastros e backups voltam ao início quando o serviço reinicia, é atualizado ou fica 15 minutos sem visitas.
- **A primeira visita demora** cerca de um minuto, se o serviço estiver parado.
- Cada `git push` na branch `main` pode publicar a versão nova automaticamente. Para tirar do ar, apague ou suspenda o serviço no painel do Render.

## Início automático (Windows)

`npm run servico instalar` cria a tarefa "Controle de Ponto" no Agendador de Tarefas, no seu usuário e sem precisar de administrador. O servidor roda sem janela, sobe em até 1 minuto depois do login no Windows e volta sozinho se cair.

| Comando (na pasta `backend`) | O que faz |
|---|---|
| `npm run servico status` | mostra se está rodando, onde fica o banco e as últimas linhas do log |
| `npm run servico parar` | para o servidor; ele só volta com `iniciar` |
| `npm run servico iniciar` | liga de novo |
| `npm run servico remover` | desfaz o início automático, sem apagar dados |

- Depois de mudar o `.env` ou atualizar o código, rode `parar` e `iniciar`.
- Se mover a pasta do projeto ou reinstalar o Node, rode `instalar` de novo.
- O servidor só roda com o usuário logado no Windows (a tela pode ficar bloqueada). Se o computador reiniciar e ninguém entrar, ou se ele suspender, o ponto fica fora do ar.
- O log fica em `servidor.log`, ao lado do banco.

## Backup

Com o servidor ligado, o sistema faz uma cópia do banco por dia: ao iniciar, se a do dia ainda não existir, ou logo depois da meia-noite. Cada cópia é conferida antes de ser guardada, e ficam as 30 mais recentes.

- **Onde ficam:** em `BACKUP_DIR`. Sem essa variável, na pasta `backups`, ao lado do banco. Isso não protege contra perda do computador ou do disco: aponte para outro lugar.
- **Cópia na hora:** `npm run backup`, que usa a mesma configuração do `.env`. As cópias manuais têm o horário no nome e nunca são apagadas sozinhas.
- **Se falhar:** a tela Hoje do gestor mostra um alerta com o motivo, a data da última cópia e o botão "Tentar agora". O sistema também tenta sozinho a cada hora, e o alerta some quando a cópia é feita. O erro técnico fica na Auditoria, em "Falha no backup".
- **O que o alerta não cobre:** ele depende do servidor ligado e de alguém abrir a tela, e não avisa se uma cópia já feita for apagada ou estragada depois. De vez em quando, abra a pasta e teste uma restauração.
- **Cuidado:** as cópias contêm dados pessoais e os hashes das senhas. Restrinja o acesso à pasta.

### Restaurar

Na pasta `backend`, no PowerShell, ajuste os dois caminhos. O primeiro é o banco que aparece em `npm run servico status`:

```powershell
$banco = "$env:LOCALAPPDATA\controle-de-ponto\empresa.db"
$copia = "D:\backup-ponto\empresa-2026-12-16.db"
npm run servico parar   # ou Ctrl+C, se você usa npm start
# guarda o banco atual completo (o -wal pode ter as últimas marcações)
foreach ($s in "", "-wal", "-shm") {
  if (Test-Path "$banco$s") { Move-Item "$banco$s" "$banco.antes-da-restauracao$s" }
}
Copy-Item $copia $banco
Remove-Item (Join-Path (Split-Path $banco) "jwt-secret") -ErrorAction SilentlyContinue
npm run servico iniciar
```

As marcações feitas depois da cópia se perdem. Apagar o `jwt-secret` encerra todas as sessões, para que nenhuma já cancelada volte a valer.

## Telas

- **Funcionário:** Ponto (marcação e comprovante), Espelho (com PDF) e Ajustes.
- **Gestor:** Hoje (quem está trabalhando, em intervalo, atrasado ou ausente agora), Solicitações (aprovar ou rejeitar), Espelho (com PDF e CSV), Equipe (cadastrar, editar, definir jornada, gerar nova senha, desativar, lançar feriados e ausências) e Auditoria.
- **Todos:** Trocar senha, no topo da tela.

## Visual

As cores ficam no início de `frontend/styles.css`:

| Cor | Código | Variável | Onde aparece |
|---|---|---|---|
| Verde | `#2E594D` | `--verde` | cabeçalho, painel do login, botões, links |
| Limão | `#D7F444` | `--limao` | botão de marcar ponto, aba atual, ponto do logo sobre o verde |
| Coral | `#F35C55` | `--coral` | contador de solicitações, ponto do logo em fundo claro |
| Creme | `#F7F6EE` | `--creme` | fundo |
| Preto | `#231F20` | `--preto` | textos, cartões no modo escuro |

Limão e coral são para áreas preenchidas, com texto em preto: em letras sobre fundo claro falta contraste. Para os horários carimbados, use `--stamp`, um coral mais escuro. No modo escuro, os botões, os links e os horários ficam mais claros. O PDF repete as cores em `lib/timesheetPdf.js`.

A fonte está em `frontend/fonts/` (licença livre OFL, incluída na pasta), então o app não depende do Google Fonts nem de internet.

### Logo

A empresa fictícia deste projeto se chama **Cravora**, de "cravar" + "hora" (hora cravada). A marca é o "C" do nome, que também é um relógio, com um ponto no vão. É um desenho próprio. O nome vem de `COMPANY_NAME` (padrão: Cravora).

- Dentro do app: função `logoMark()`, em `lib.js`.
- Para documentos e e-mails: `frontend/icons/logo-fundo-claro.svg` e `logo-fundo-escuro.svg`.
- Ícone do app: `frontend/icons/icon.svg`, com as versões PNG de 192 e 512 pixels. Se mudar o desenho, troque todos.

### Acessibilidade

Ao criar telas novas, mantenha o padrão: um `h1` por tela, `label` em todo campo, tabelas pela função `table()` e janelas por `openDialog()` (ambas em `lib.js`, já com os rótulos para leitores de tela). Se vários botões iguais aparecerem em uma lista, use `aria-label` com o nome da pessoa ou a data.

## Configuração

No arquivo `backend/.env` (modelo em `.env.example`) ou em variáveis de ambiente:

`PORT` (3000) · `DB_PATH` · `JWT_SECRET` (opcional, mínimo de 32 caracteres) · `COMPANY_TZ` (America/Sao_Paulo) · `COMPANY_NAME` (Cravora) · `AUTO_SEED` (`false` desliga os dados de exemplo) · `TRUST_PROXY` (0) · `BACKUP_DIR` (`backups`, ao lado do banco) · `BACKUP_KEEP` (30).

O segredo que assina as sessões é gerado na primeira execução e fica no arquivo `jwt-secret`, ao lado do banco. Quem tiver esse arquivo consegue entrar como qualquer usuário: não envie por e-mail nem para o Git. Para trocar o segredo, pare o servidor, apague o arquivo e inicie de novo; todos precisarão entrar outra vez.

Se houver um proxy na frente do app (por exemplo, para HTTPS), defina `TRUST_PROXY=1`. Sem isso, todos parecem ter o mesmo IP, e o limite de tentativas bloqueia quem não devia.

O banco fica em `backend/data/ponto.db`. Se o projeto estiver em uma pasta sincronizada (OneDrive, Google Drive), guarde o banco fora dela, porque a sincronização pode travar ou corromper o arquivo em uso. O modelo `.env.example` já faz isso.

## Estrutura

```
ponto-mvp/
├── README.md
├── render.yaml                # demonstração na internet (Render)
├── .gitignore · .gitattributes # o que fica fora do Git e as quebras de linha
├── docs/modelagem.md          # diagrama do banco e decisões
├── frontend/                  # PWA
│   ├── app.js                 # telas do funcionário e do gestor
│   ├── lib.js                 # sessão, API, relógio do servidor, datas, tabelas e janelas
│   ├── sw.js                  # cache só dos arquivos do app, nunca da API
│   └── index.html · styles.css · manifest.webmanifest · icons/ · fonts/
└── backend/
    ├── .env.example           # modelo de configuração
    ├── scripts/servico.ps1    # início automático no Windows
    ├── src/
    │   ├── server.js          # sobe o servidor
    │   ├── service.js         # sobe sem janela, com log em arquivo
    │   ├── app.js             # monta o Express e trata erros
    │   ├── config.js
    │   ├── db/ schema.sql · database.js · seed.js · manager.js
    │   ├── middleware/auth.js # JWT + perfil
    │   ├── routes/ auth · punches · adjustments · employees · daysOff · manager
    │   └── lib/ time · timesheet · timesheetPdf · today · schedule · holidays · audit · csv · backup · password · rateLimit · secret · userFields · ...
    └── test/ api · backup · employees · holidays · manager · pdf · punches · ratelimit · schedule · secret · today (.test.js)
```

## Histórico de versões (Git)

O código fica em https://github.com/Gusttavo-Luiz/CONTROLE-DE-PONTO, na branch `main`. Para baixar em outro computador:

```bash
git clone https://github.com/Gusttavo-Luiz/CONTROLE-DE-PONTO.git
```

No dia a dia, rode na pasta do projeto:

| Comando | O que faz |
|---|---|
| `git pull` | traz as versões que estão no GitHub; rode antes de começar |
| `git status` | mostra o que mudou desde a última versão |
| `git diff` | mostra as mudanças linha a linha |
| `git add -A` e `git commit -m "O que mudou"` | grava uma nova versão neste computador |
| `git push` | envia as versões gravadas para o GitHub |
| `git log --oneline` | lista as versões |
| `git restore caminho/do/arquivo` | descarta as mudanças de um arquivo ainda não gravadas (não dá para recuperá-las) |
| `git revert <código>` | desfaz uma versão, criando outra; o histórico continua |

Rode `npm test` antes de enviar.

- **Fica fora do Git** (`.gitignore`): banco, cópias de segurança, `jwt-secret`, `.env`, logs, espelhos exportados e `node_modules`. O Git guarda o código, não as marcações: para elas, use o backup.
- **O repositório é privado,** mas já foi público. Quem tiver acesso vê o código e todo o histórico. Nunca grave dados reais de funcionários, senhas ou o arquivo `.env`.
- **Não force a entrada de um arquivo ignorado** (`git add -f`). Um segredo gravado continua no histórico mesmo depois de apagado.
- **Pasta sincronizada:** prefira manter o projeto fora do OneDrive, porque a sincronização pode corromper o histórico (pasta `.git`). Para usar em dois computadores, clone do GitHub em cada um.

## API

Todas as rotas (exceto `login`, `config` e `health`) exigem `Authorization: Bearer <token>`. Erros voltam como `{ "error": "mensagem" }`.

| Método e rota | Perfil | O que faz |
|---|---|---|
| `GET /api/config` | — | nome e fuso da empresa, `server_time` |
| `POST /api/auth/login` | — | `{email, password}` → `{token, user}` |
| `GET /api/auth/me` | todos | usuário logado |
| `POST /api/auth/password` | todos | `{current_password, new_password}` troca a própria senha; devolve novo `token` |
| `GET /api/punches/today` | funcionário | registros de hoje, `options` (o que pode ser marcado e o que cada opção pula), `missing` (o que ficou faltando), `effective` (horários que valem), `server_time` |
| `POST /api/punches` | funcionário | `{type, skip}` registra a marcação; devolve registro + comprovante. Para pular marcações, `skip` precisa listar exatamente as que ficam faltando |
| `GET /api/punches/:id/receipt` | funcionário | comprovante (nome, data, hora, tipo, código) |
| `GET /api/punches/timesheet?from&to` | funcionário | próprio espelho (padrão: mês atual), com saldo por dia e `summary` (totais e banco de horas) |
| `GET /api/punches/timesheet.pdf?from&to` | funcionário | próprio espelho em PDF |
| `POST /api/adjustments` | funcionário | `{work_date, punch_type, new_time:"HH:MM", justification}` |
| `GET /api/adjustments?status=` | todos | funcionário vê as suas; gestor vê todas |
| `POST /api/adjustments/:id/approve` | gestor | aprova (`note` opcional) |
| `POST /api/adjustments/:id/reject` | gestor | rejeita (`note` obrigatória) |
| `GET /api/manager/employees` | gestor | lista de funcionários, inclusive desativados |
| `POST /api/manager/employees` | gestor | `{name, email, schedule, valid_from}` cadastra (sem `schedule`, usa a padrão); devolve `temporary_password` uma única vez |
| `PATCH /api/manager/employees/:id` | gestor | altera `name`, `email` e/ou `active` |
| `PUT /api/manager/employees/:id/schedule` | gestor | `{valid_from, start, break_start, break_end, end, weekdays}` define a jornada a partir da data; `weekdays` de 0 (domingo) a 6 |
| `GET` · `POST /api/manager/days-off` | gestor | lista e lança feriados e ausências: `{user_id, from, to, reason, note}`; sem `user_id`, vale para todos. A lista traz também `holidays`, os feriados nacionais dos próximos 12 meses |
| `DELETE /api/manager/days-off/:id` | gestor | remove um lançamento |
| `POST /api/manager/employees/:id/reset-password` | gestor | gera nova senha provisória |
| `GET /api/manager/today` | gestor | situação de cada funcionário ativo agora: `counts` (totais) e `people` (situação, jornada, marcações, atraso e o que ficou faltando), mais `backup`: `null` ou o alerta de falha |
| `POST /api/manager/backup` | gestor | faz a cópia de hoje, se ainda não existir; devolve `backup` (`null` = tudo certo) |
| `GET /api/manager/timesheet?user_id&from&to` | gestor | espelho por funcionário e período, com saldo e `summary` |
| `GET /api/manager/timesheet.csv?from&to[&user_id]` | gestor | exportação CSV (`;`, UTF-8 com BOM, abre direto no Excel) |
| `GET /api/manager/timesheet.pdf?from&to[&user_id]` | gestor | espelho em PDF para assinatura; sem `user_id`, um arquivo com todos |
| `GET /api/manager/audit?from&to&user_id&limit` | gestor | trilha de auditoria |

Tipos de marcação: `entrada`, `saida_intervalo`, `volta_intervalo`, `saida`. Períodos: `AAAA-MM-DD`, máximo de 93 dias.

## Como as regras foram atendidas

- **Hora vem do servidor:** o horário é gerado no backend; o corpo da requisição não tem campo de horário (e o teste confirma que um horário forjado é ignorado).
- **Sem editar/apagar:** a API não tem essas rotas e o banco bloqueia `UPDATE`/`DELETE` por trigger.
- **Marcação esquecida:** o botão principal sugere a próxima marcação, e "Esqueci uma marcação" permite registrar outra mais adiante. O funcionário confirma o que vai ficar faltando, e o cartão do dia oferece o pedido de ajuste já preenchido. O que ficou para trás só entra por ajuste, e o ajuste aprovado conta na sequência do dia.
- **Jornada:** cada funcionário tem a sua (dias, horários e intervalo), válida a partir de uma data. Mudar a jornada não altera os dias anteriores a essa data e substitui as que começariam depois dela. Quem já estava cadastrado recebeu a padrão: segunda a sexta, 08:00 às 17:00, com intervalo de 12:00 às 13:00.
- **Saldo do dia:** horas trabalhadas menos previstas. Trabalho em dia de folga ou feriado é todo crédito, e falta desconta a jornada do dia.
- **Tolerância (CLT, art. 58, § 1º):** diferenças de até 5 minutos na entrada, na duração do intervalo e na saída, somando até 10 no dia, não contam. Passou do limite, conta a diferença inteira. Os valores ficam em `lib/timesheet.js`.
- **Banco de horas:** soma dos saldos desde o início da jornada. Dias incompletos ficam de fora até o ajuste, e o dia de hoje só entra depois da saída (o mesmo vale para as horas previstas do período).
- **Feriados nacionais:** são automáticos, em qualquer ano e sem internet: ninguém leva falta, o banco não é descontado, e quem trabalha ganha as horas como crédito. A lista inclui a Sexta-feira Santa e a Consciência Negra (desde 2024) e fica em `lib/holidays.js`. Em Equipe aparecem os próximos 12 meses. Uma folga do banco de horas que passe por um feriado não desconta esse dia.
- **Feriados e ausências:** para o resto, o gestor lança em Equipe: feriado estadual ou municipal, Carnaval e Corpus Christi (são pontos facultativos), férias, atestado e folgas. Feriado, férias, atestado e folga abonada não contam como falta. "Folga do banco de horas" desconta a jornada do dia. São dias inteiros, para uma pessoa ou para todos.
- **Tela Hoje:** abre quando o gestor entra e se atualiza a cada minuto enquanto está visível. Sem marcação, o funcionário aparece como "Atrasado" depois dos 5 minutos de tolerância e como "Não marcou" quando a jornada termina; a falta só entra no espelho no dia seguinte. "Passou do horário" indica que a jornada acabou e a saída não foi marcada: pode ser hora extra ou esquecimento.
- **Espelho em PDF:** em A4, com jornada, marcações, saldos, totais e linhas para as assinaturas do funcionário e do gestor. Horários ajustados levam `*`, e o original aparece abaixo da tabela. Para o mês fechado, use "Mês passado": um período que inclui hoje sai com o aviso "Período em aberto". Em "todos", cada pessoa começa em uma página nova.
- **Dia sem intervalo:** com entrada e saída, mas sem nenhuma marcação de intervalo, as horas são somadas sem desconto e o dia aparece como "Sem intervalo", para o gestor conferir.
- **Correção por ajuste:** o funcionário informa data, tipo, horário e justificativa (mín. 10 caracteres). O gestor aprova ou rejeita; o original permanece e o espelho mostra os dois.
- **Cadastro e senhas:** funcionário é desativado, nunca apagado. A senha provisória precisa ser trocada no primeiro acesso, e toda troca encerra as sessões abertas.
- **Limite de tentativas:** 5 erros de senha no mesmo e-mail e IP, ou 50 no mesmo IP, bloqueiam por 15 minutos (resposta `429`). O gestor libera o bloqueio do e-mail gerando uma nova senha. A troca de senha aceita 5 erros da senha atual.
- **Auditoria:** cadastro e senhas (sem gravar a senha), login (com falhas e bloqueios), marcação, pedido, aprovação/rejeição e exportação em CSV ou PDF pelo gestor, sempre com usuário e data/hora do servidor.

## Limitações do protótipo

- A tela cadastra só funcionários. Gestores são criados pelo comando `npm run gestor`, e não há como desativar um gestor.
- Não há "esqueci minha senha" por e-mail: o gestor gera uma senha provisória.
- O app não marca ponto sem conexão, de propósito: o horário precisa vir do servidor.
- Instalar o app no celular exige HTTPS. Em `http://` ele abre no navegador, mas não instala (exceto em `localhost`).
- Até 4 marcações por dia (um intervalo só), sem turno que atravesse a meia-noite.
- O banco de horas só acumula: não há lançamento de horas pagas, prazo de validade, nem percentuais (50%, 100%) ou adicional noturno.
- A tela Hoje não envia avisos: o gestor precisa estar com ela aberta.
- O PDF é um documento interno: não traz CPF nem CNPJ (o sistema não guarda esses dados), não tem assinatura digital e não foi validado com as exigências da Portaria MTP 671/2021.
- Só os feriados nacionais são automáticos, e não há como desligar um deles. Se uma lei criar ou mudar um feriado, atualize `lib/holidays.js`.
- As ausências valem para o dia inteiro (não há atestado de meio período).
- As regras de cálculo são uma base. Acordos coletivos e o banco de horas têm exigências próprias: valide com o RH.
- O backup é diário: entre uma cópia e outra, as marcações existem só no banco. Com o servidor desligado, não há cópia.
- O limite de tentativas fica em memória: reiniciar o servidor libera os bloqueios.
- O servidor local não tem HTTPS (a demonstração no Render tem).
- Quem tem acesso direto ao arquivo SQLite pode remover os triggers; para uso real, use um banco com permissões e backups.
- Para uso oficial, valide com RH/jurídico as exigências legais do ponto eletrônico (Portaria MTP 671/2021) e a LGPD; este protótipo não pretende cumpri-las.
