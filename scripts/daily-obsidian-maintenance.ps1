param(
    [string]$Date,
    [string]$VaultPath,
    [switch]$Write,
    [switch]$SkipIdeaNote
)

$ErrorActionPreference = "Stop"
$resultsRoot = Join-Path (Split-Path -Parent $PSScriptRoot) "results\daily-maintenance"

function Resolve-DefaultVaultPath {
    $defaultVaultPath = Join-Path $HOME "Obsidian Vault"
    if (Test-Path $defaultVaultPath) {
        return $defaultVaultPath
    }

    throw "Could not find Obsidian Vault at $defaultVaultPath"
}

if (-not $VaultPath) {
    $VaultPath = Resolve-DefaultVaultPath
}

if ($Date -and $Date -notmatch '^\d{4}-\d{2}-\d{2}$') {
    throw "Date must be in YYYY-MM-DD format."
}

$env:OBSIDIAN_VAULT = $VaultPath

$args = @((Join-Path $PSScriptRoot "daily-obsidian-maintenance.mjs"))
if ($Write) {
    $args += "--write"
}
if ($Date) {
    $args += @("--date", $Date)
}
if ($SkipIdeaNote) {
    $args += "--skip-idea-note"
}

New-Item -ItemType Directory -Force -Path $resultsRoot | Out-Null
$result = & node @args
if ($LASTEXITCODE -ne 0) {
    throw "daily-obsidian-maintenance.mjs failed."
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$resultPath = Join-Path $resultsRoot "$stamp.json"
Set-Content -Path $resultPath -Value $result -Encoding utf8
Write-Output $result
