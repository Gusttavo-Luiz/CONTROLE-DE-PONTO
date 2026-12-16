# Início automático do servidor pelo Agendador de Tarefas do Windows (não precisa de administrador).
# Uso, na pasta backend:  npm run servico instalar | status | parar | iniciar | remover
# Este arquivo precisa continuar em UTF-8 com BOM: sem ele, o Windows PowerShell estraga os acentos.
param(
  [ValidateSet('instalar', 'status', 'parar', 'iniciar', 'remover')][string]$Acao = 'status',
  [string]$Tarefa = 'Controle de Ponto'
)
$ErrorActionPreference = 'Stop'
$backend = Split-Path $PSScriptRoot
Set-Location -LiteralPath $backend

function Stop-WithMessage($texto) { Write-Host "Erro: $texto" -ForegroundColor Red; exit 1 }
function Get-Tarefa { Get-ScheduledTask -TaskName $Tarefa -TaskPath '\' -ErrorAction SilentlyContinue }
function Assert-Instalada { if (-not (Get-Tarefa)) { Stop-WithMessage 'o início automático não está instalado. Rode: npm run servico instalar' } }
function Test-Porta($porta) { [bool](Get-NetTCPConnection -LocalPort $porta -State Listen -ErrorAction SilentlyContinue) }

function Get-Situacao {
  [Console]::OutputEncoding = [Text.Encoding]::UTF8
  $json = & node 'src/service.js' '--check'
  if ($LASTEXITCODE -ne 0) { Stop-WithMessage 'a configuração tem um problema (veja a mensagem acima).' }
  $json | ConvertFrom-Json
}

function Start-Servidor($cfg) {
  if (Test-Porta $cfg.port) { Stop-WithMessage "a porta $($cfg.port) já está em uso. Feche o outro servidor ou mude PORT no arquivo .env." }
  Enable-ScheduledTask -TaskName $Tarefa | Out-Null
  Start-ScheduledTask -TaskName $Tarefa
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Porta $cfg.port) { Write-Host "Servidor no ar: http://localhost:$($cfg.port)" -ForegroundColor Green; return }
  }
  Stop-WithMessage "o servidor não respondeu. Veja o log: $($cfg.logFile)"
}

function Stop-Servidor($cfg) {
  # Desativa antes de parar: senão a tarefa religaria o servidor em até 1 minuto.
  Disable-ScheduledTask -TaskName $Tarefa | Out-Null
  Stop-ScheduledTask -TaskName $Tarefa
  # O Agendador encerra o conhost, mas deixa o Node rodando. Encerra o processo que atende a porta,
  # e só se for mesmo o nosso servidor (nunca outro programa que esteja nela).
  $donos = Get-NetTCPConnection -LocalPort $cfg.port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
  foreach ($id in $donos) {
    $processo = Get-CimInstance Win32_Process -Filter "ProcessId = $id"
    if ($processo.Name -eq 'node.exe' -and $processo.CommandLine -like '*src\service.js*') { Stop-Process -Id $id -Force }
  }
  for ($i = 0; $i -lt 20 -and (Test-Porta $cfg.port); $i++) { Start-Sleep -Milliseconds 500 }
  if (Test-Porta $cfg.port) { Stop-WithMessage "a porta $($cfg.port) continua em uso. Pode haver outro servidor aberto em um terminal." }
}

switch ($Acao) {
  'instalar' {
    if (-not (Test-Path '.env')) { Stop-WithMessage 'falta o arquivo .env. Copie o .env.example para .env e ajuste.' }
    $cfg = Get-Situacao
    if ($cfg.hasExampleUsers) { Stop-WithMessage "o banco $($cfg.dbPath) tem usuários de exemplo, com senhas públicas. Use um banco novo (DB_PATH no .env)." }
    if (-not $cfg.hasManager) { Stop-WithMessage 'ainda não há gestor cadastrado. Rode antes: npm run gestor' }
    if (Get-Tarefa) { Stop-Servidor $cfg }

    $node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    # conhost --headless executa o Node sem abrir janela.
    $acaoTarefa = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless `"$node`" src\service.js" -WorkingDirectory $backend
    # Confere a cada minuto; se o servidor já estiver rodando, não faz nada (IgnoreNew).
    # Assim ele sobe após o login do Windows e volta sozinho se cair.
    $gatilho = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 1)
    $opcoes = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $Tarefa -Action $acaoTarefa -Trigger $gatilho -Settings $opcoes -Description 'Servidor do Controle de Ponto' -Force | Out-Null
    Start-Servidor $cfg
    Write-Host "Início automático instalado.`n  Banco:   $($cfg.dbPath)`n  Backups: $($cfg.backupDir)`n  Log:     $($cfg.logFile)"
  }
  'iniciar' { Assert-Instalada; Start-Servidor (Get-Situacao) }
  'parar' { Assert-Instalada; Stop-Servidor (Get-Situacao); Write-Host 'Servidor parado. Ele não volta sozinho até você rodar: npm run servico iniciar' }
  'remover' { Assert-Instalada; Stop-Servidor (Get-Situacao); Unregister-ScheduledTask -TaskName $Tarefa -Confirm:$false; Write-Host 'Início automático removido. Os dados continuam no lugar.' }
  'status' {
    $t = Get-Tarefa
    if (-not $t) { Write-Host 'Início automático: não instalado.'; return }
    $cfg = Get-Situacao
    $nomes = @{ Running = 'rodando'; Ready = 'aguardando (religa em até 1 minuto)'; Disabled = 'parado' }
    $estado = $nomes["$($t.State)"]; if (-not $estado) { $estado = "$($t.State)" }
    Write-Host "Servidor: $estado`n  Endereço: http://localhost:$($cfg.port)`n  Banco:    $($cfg.dbPath)`n  Backups:  $($cfg.backupDir)`n  Log:      $($cfg.logFile)"
    if (Test-Path -LiteralPath $cfg.logFile) { Write-Host "`nÚltimas linhas do log:"; Get-Content -LiteralPath $cfg.logFile -Tail 5 -Encoding UTF8 }
  }
}
