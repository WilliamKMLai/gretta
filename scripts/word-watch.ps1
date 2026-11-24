<#
.SYNOPSIS
  GRETTA - hidden Windows Microsoft Word process lifecycle watcher (scripts/word-watch.ps1).

.DESCRIPTION
  Invoked windowless by the GRETTA ONLOGON Scheduled Task:
    powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ...

  Runs with zero Node.js processes while Microsoft Word (WINWORD.EXE) is closed,
  starts scripts/serve-local.mjs windowless as soon as WINWORD opens, and terminates
  its process tree cleanly (taskkill.exe /PID ... /T /F) once WINWORD stays closed
  for the stop grace period (default 6s).
#>
param(
  [Parameter(Position = 0)]
  [string]$NodePath = 'node',

  [Parameter(Position = 1)]
  [string]$ServeScript = '',

  [Parameter(Position = 2)]
  [string]$LogFile = ''
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir

$StateDir = if ($env:GRETTA_STATE_DIR) {
  $env:GRETTA_STATE_DIR
} else {
  Join-Path $HOME '.gretta'
}
$env:GRETTA_STATE_DIR = $StateDir

if (-not $ServeScript) {
  $ServeScript = Join-Path $ScriptDir 'serve-local.mjs'
}
if (-not $LogFile) {
  $LogFile = Join-Path (Join-Path $StateDir 'logs') 'daemon.log'
}

$PollSec = if ($env:GRETTA_WATCH_POLL_SEC) {
  [double]$env:GRETTA_WATCH_POLL_SEC
} else {
  2.0
}
if ($PollSec -le 0) {
  $PollSec = 0.1
}

$StopGraceSec = if ($env:GRETTA_WATCH_STOP_GRACE_SEC) {
  [double]$env:GRETTA_WATCH_STOP_GRACE_SEC
} else {
  6.0
}
if ($StopGraceSec -lt 0) {
  $StopGraceSec = 0.0
}

$WordProcessName = if ($env:GRETTA_WORD_PROCESS_NAME) {
  $env:GRETTA_WORD_PROCESS_NAME
} else {
  'WINWORD'
}

$LogDir = Split-Path -Parent $LogFile
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
if ($LogDir) {
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
}

$WatcherPidFile = Join-Path $StateDir 'watcher.pid'
$DaemonPidFile = Join-Path $StateDir 'daemon.pid'

function Write-WatcherLog([string]$Level, [string]$Message) {
  $ts = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  $line = "$ts [$Level] [watcher] $Message"
  try {
    Add-Content -Path $LogFile -Value $line -Encoding utf8 -ErrorAction SilentlyContinue
  } catch {
    # Never crash the watcher over log append contention.
  }
}

function Format-WinProcessArg([string]$Value) {
  if ($Value -notmatch '[\s"]') {
    return $Value
  }
  $escaped = $Value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
  return '"' + $escaped + '"'
}

$script:DaemonProc = $null
$WordWasClosed = $false
$ClosedElapsedSec = 0.0
$SleepMs = [Math]::Max(50, [int][Math]::Round($PollSec * 1000))

function Stop-GrettaDaemon([string]$Reason) {
  if ($null -ne $script:DaemonProc) {
    try {
      if (-not $script:DaemonProc.HasExited) {
        $daemonPid = $script:DaemonProc.Id
        Write-WatcherLog 'INFO' "$Reason (PID $daemonPid)..."
        & taskkill.exe /PID "$daemonPid" /T /F *> $null
        $null = $script:DaemonProc.WaitForExit(5000)
        Write-WatcherLog 'INFO' 'GRETTA local server stopped (0 Node processes running).'
      }
    } catch {
      # Process may have already exited between check and taskkill.
    } finally {
      $script:DaemonProc = $null
    }
  }
  Remove-Item -Path $DaemonPidFile -Force -ErrorAction SilentlyContinue
}

Set-Content -Path $WatcherPidFile -Value "$PID" -Encoding ascii
Write-WatcherLog 'INFO' "Watching for '$WordProcessName' (watcher PID $PID, poll=${PollSec}s, grace=${StopGraceSec}s; Node server off until Word opens)."

try {
  while ($true) {
    $wordProcs = Get-Process -Name $WordProcessName -ErrorAction SilentlyContinue
    if ($null -ne $wordProcs) {
      $WordWasClosed = $false
      $ClosedElapsedSec = 0.0

      if ($null -ne $script:DaemonProc -and $script:DaemonProc.HasExited) {
        $script:DaemonProc = $null
        Remove-Item -Path $DaemonPidFile -Force -ErrorAction SilentlyContinue
      }

      if ($null -eq $script:DaemonProc) {
        Write-WatcherLog 'INFO' "'$WordProcessName' is open - starting GRETTA local server ($NodePath $ServeScript)..."
        $argLine = (@($ServeScript, '--log-file', $LogFile) | ForEach-Object { Format-WinProcessArg $_ }) -join ' '
        $script:DaemonProc = Start-Process `
          -FilePath $NodePath `
          -ArgumentList $argLine `
          -WorkingDirectory $RepoRoot `
          -WindowStyle Hidden `
          -PassThru
        Write-WatcherLog 'INFO' "GRETTA local server started (PID $($script:DaemonProc.Id))."
      }
    } else {
      if ($null -ne $script:DaemonProc) {
        if ($script:DaemonProc.HasExited) {
          $script:DaemonProc = $null
          Remove-Item -Path $DaemonPidFile -Force -ErrorAction SilentlyContinue
          $WordWasClosed = $false
          $ClosedElapsedSec = 0.0
        } else {
          if (-not $WordWasClosed) {
            $WordWasClosed = $true
            $ClosedElapsedSec = 0.0
          } else {
            $ClosedElapsedSec += $PollSec
          }

          if ($ClosedElapsedSec -ge $StopGraceSec) {
            Stop-GrettaDaemon "'$WordProcessName' closed for >= ${StopGraceSec}s; stopping GRETTA local server"
            $WordWasClosed = $false
            $ClosedElapsedSec = 0.0
          }
        }
      } else {
        $WordWasClosed = $false
        $ClosedElapsedSec = 0.0
      }
    }

    Start-Sleep -Milliseconds $SleepMs
  }
} finally {
  Stop-GrettaDaemon 'Watcher exiting; stopping GRETTA local server'
  if (Test-Path -LiteralPath $WatcherPidFile) {
    try {
      $recordedPid = (Get-Content -LiteralPath $WatcherPidFile -Raw -ErrorAction SilentlyContinue).Trim()
      if (-not $recordedPid -or $recordedPid -eq "$PID") {
        Remove-Item -LiteralPath $WatcherPidFile -Force -ErrorAction SilentlyContinue
      }
    } catch {
      Remove-Item -LiteralPath $WatcherPidFile -Force -ErrorAction SilentlyContinue
    }
  }
}
