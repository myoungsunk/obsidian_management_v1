param(
    [string]$VaultPath,
    [string]$RunSource = "scheduled",
    [int]$StartupDelaySeconds = 0
)

$ErrorActionPreference = "Stop"
$script:TranscriptStarted = $false
$toolRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$defaultVaultPath = Join-Path $HOME "Obsidian Vault"
$vaultPilotScript = Join-Path $PSScriptRoot "vaultpilot-phase1.ps1"
$logRoot = Join-Path $toolRoot "results\task-logs\vaultpilot-phase1"
$mutexName = "Global\VaultPilotPhase1ScheduledRun"
$mutex = New-Object System.Threading.Mutex($false, $mutexName)
$hasHandle = $false

function Write-LogLine {
    param([string]$Message)

    $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "[$timestamp] $Message"
}

try {
    if (-not $VaultPath) {
        $VaultPath = $defaultVaultPath
    }

    if (-not (Test-Path $VaultPath)) {
        throw "Vault path not found: $VaultPath"
    }

    if (-not (Test-Path $logRoot)) {
        New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
    }

    $hasHandle = $mutex.WaitOne(0)
    if (-not $hasHandle) {
        Write-LogLine "Skipped run because another VaultPilot scheduled run is active."
        exit 0
    }

    $timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $transcriptPath = Join-Path $logRoot "$timestamp-$RunSource.log"
    Start-Transcript -Path $transcriptPath -Force | Out-Null
    $script:TranscriptStarted = $true

    Write-LogLine "VaultPilot scheduled run started."
    Write-LogLine "Run source: $RunSource"
    Write-LogLine "Vault path: $VaultPath"
    Write-LogLine "Working directory: $toolRoot"

    if ($StartupDelaySeconds -gt 0) {
        Write-LogLine "Sleeping for $StartupDelaySeconds seconds before execution."
        Start-Sleep -Seconds $StartupDelaySeconds
    }

    Push-Location $toolRoot
    try {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $vaultPilotScript -VaultPath $VaultPath
        if ($LASTEXITCODE -ne 0) {
            throw "VaultPilot Phase 1 exited with code $LASTEXITCODE."
        }
    }
    finally {
        Pop-Location
    }

    Write-LogLine "VaultPilot scheduled run completed successfully."
    exit 0
}
catch {
    Write-Error $_
    exit 1
}
finally {
    if ($script:TranscriptStarted) {
        Stop-Transcript | Out-Null
    }

    if ($hasHandle) {
        $mutex.ReleaseMutex() | Out-Null
    }

    $mutex.Dispose()
}
