param(
    [string]$TaskPath = "\Obsidian\",
    [string]$VaultPilotTaskName = "VaultPilotPhase1OnLogon",
    [string]$VaultPilotDailyTaskName = "VaultPilotPhase1DailyNoon"
)

$ErrorActionPreference = "Stop"

foreach ($taskName in @($VaultPilotTaskName, $VaultPilotDailyTaskName)) {
    if (Get-ScheduledTask -TaskName $taskName -TaskPath $TaskPath -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -TaskPath $TaskPath -Confirm:$false
        Write-Output "Removed scheduled task $TaskPath$taskName"
    }
    else {
        Write-Output "Scheduled task $TaskPath$taskName was not registered."
    }
}
