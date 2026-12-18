param(
  [ValidateSet("install", "uninstall", "start", "stop", "restart", "status", "logs")]
  [string]$Action = "status"
)

$ErrorActionPreference = "Stop"
$TaskName = "HumMusicServer"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir "..\..")
$VbsPath = Join-Path $ScriptDir "start-hum-hidden.vbs"
$PidFile = Join-Path $RepoRoot "data\hum-server.pid"
$LogFile = Join-Path $RepoRoot "data\hum-server.log"

function Stop-HumServer {
  $stopped = $false
  if (Test-Path $PidFile) {
    $rawPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($rawPid -match '^\d+$') {
      $proc = Get-Process -Id ([int]$rawPid) -ErrorAction SilentlyContinue
      if ($proc) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        $stopped = $true
      }
    }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  }

  # Also catch any process listening on port 4173 (e.g., started manually earlier)
  $conns = Get-NetTCPConnection -LocalPort 4173 -State Listen -ErrorAction SilentlyContinue
  foreach ($conn in $conns) {
    if ($conn.OwningProcess -gt 0) {
      Stop-Process -Id $conn.OwningProcess -Force -ErrorAction SilentlyContinue
      $stopped = $true
    }
  }

  if ($stopped) {
    Write-Host "Stopped hum server."
  } else {
    Write-Host "hum server was not running."
  }
}

function Start-HumServer {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task) {
    Start-ScheduledTask -TaskName $TaskName
  } else {
    Start-Process -FilePath "wscript.exe" -ArgumentList "//B", "//Nologo", "`"$VbsPath`"" -WindowStyle Hidden
  }
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 250
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:4173/api/health" -TimeoutSec 2
      Write-Host "hum server is running silently in the background (v$($health.version), auth=$($health.authEnabled))."
      return
    } catch {
      # Still starting
    }
  }
  Write-Warning "hum server did not respond on http://127.0.0.1:4173/api/health yet. Check $LogFile."
}

switch ($Action) {
  "install" {
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $taskAction = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B //Nologo `"$VbsPath`""
    $settings = New-ScheduledTaskSettingsSet `
      -AllowStartIfOnBatteries `
      -DontStopIfGoingOnBatteries `
      -ExecutionTimeLimit ([TimeSpan]::Zero) `
      -RestartCount 3 `
      -RestartInterval (New-TimeSpan -Minutes 1) `
      -StartWhenAvailable
    Register-ScheduledTask -TaskName $TaskName -Trigger $trigger -Action $taskAction -Settings $settings -Force | Out-Null
    Write-Host "Installed Windows logon task '$TaskName' (hidden, zero terminal pop-up)."
  }
  "uninstall" {
    Stop-HumServer
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Uninstalled Windows logon task '$TaskName'."
  }
  "start" {
    Start-HumServer
  }
  "stop" {
    Stop-HumServer
  }
  "restart" {
    Stop-HumServer
    Start-Sleep -Milliseconds 300
    Start-HumServer
  }
  "status" {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Write-Host "Scheduled Task: $(if ($task) { $task.State } else { 'Not installed' })"
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:4173/api/health" -TimeoutSec 2
      Write-Host "HTTP Health:    OK (v$($health.version), auth=$($health.authEnabled))"
    } catch {
      Write-Host "HTTP Health:    NOT RUNNING"
    }
  }
  "logs" {
    if (Test-Path $LogFile) {
      Get-Content $LogFile -Tail 50
    } else {
      Write-Host "No log file yet at $LogFile"
    }
  }
}
