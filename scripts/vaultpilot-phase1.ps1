param(
    [string]$VaultPath,
    [string]$Date,
    [switch]$Preview
)

$ErrorActionPreference = "Stop"
$profilePath = Join-Path (Split-Path -Parent $PSScriptRoot) "profiles\vaultpilot-phase1.json"
$profile = Get-Content $profilePath -Raw | ConvertFrom-Json
$phase1ContextExcludes = @(
    "Templates/",
    "System/",
    "History/",
    "copilot/",
    "Daily Notes/",
    "Mail Threads/",
    "Mail Projects/",
    "Excalidraw/"
)

Write-Output "$($profile.name)"
Write-Output "Target API model: $($profile.targetModel)"
Write-Output "Flow: $($profile.tasks -join ' -> ')"

$maintainParams = @{
    Organize = $true
    Daily = $true
    Link = $true
    OrganizeTargetPrefix = @("Inbox/")
    LinkTargetPrefix = @("Inbox/")
    OrganizeExcludePrefix = $phase1ContextExcludes
    LinkExcludePrefix = $phase1ContextExcludes
}

if (-not $Preview) {
    $maintainParams.Write = $true
}

if ($VaultPath) {
    $maintainParams.VaultPath = $VaultPath
}

if ($Date) {
    $maintainParams.DailyDate = $Date
}

& (Join-Path $PSScriptRoot "maintain-real-vault.ps1") @maintainParams
exit $LASTEXITCODE
