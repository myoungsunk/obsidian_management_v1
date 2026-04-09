param(
    [string]$VaultPath,
    [string]$TaskPath = "\Obsidian\",
    [string]$VaultPilotTaskName = "VaultPilotPhase1OnLogon",
    [string]$VaultPilotDailyTaskName = "VaultPilotPhase1DailyNoon",
    [string]$DailyRunTime = "12:00"
)

$ErrorActionPreference = "Stop"
$defaultVaultPath = Join-Path $HOME "Obsidian Vault"
$scheduledRunnerPath = Join-Path $PSScriptRoot "run-vaultpilot-phase1-scheduled.ps1"
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

if (-not $VaultPath) {
    $VaultPath = $defaultVaultPath
}

if (-not (Test-Path $VaultPath)) {
    throw "Vault path not found: $VaultPath"
}

if (-not (Test-Path $scheduledRunnerPath)) {
    throw "Scheduled runner script not found: $scheduledRunnerPath"
}

$action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scheduledRunnerPath`" -VaultPath `"$VaultPath`" -RunSource Logon -StartupDelaySeconds 180"

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$dailyAction = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scheduledRunnerPath`" -VaultPath `"$VaultPath`" -RunSource DailyNoon"
$dailyTrigger = New-ScheduledTaskTrigger -Daily -At $DailyRunTime
$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 2) `
    -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

$task = Register-ScheduledTask `
    -TaskName $VaultPilotTaskName `
    -TaskPath $TaskPath `
    -Description "Run VaultPilot Phase 1 automatically at user logon." `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Force

$dailyTask = Register-ScheduledTask `
    -TaskName $VaultPilotDailyTaskName `
    -TaskPath $TaskPath `
    -Description "Run VaultPilot Phase 1 automatically every day at 12:00." `
    -Action $dailyAction `
    -Trigger $dailyTrigger `
    -Settings $settings `
    -Principal $principal `
    -Force

@($task, $dailyTask) | Select-Object TaskName, TaskPath, State | Format-Table -AutoSize
