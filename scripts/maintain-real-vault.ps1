param(
    [string]$VaultPath,
    [switch]$Write,
    [switch]$Organize,
    [switch]$Daily,
    [switch]$Link,
    [switch]$Export,
    [string]$DailyDate,
    [string]$ExportPath,
    [string[]]$OrganizeTargetPrefix,
    [string[]]$OrganizeExcludePrefix,
    [string[]]$LinkTargetPrefix,
    [string[]]$LinkExcludePrefix
)

$ErrorActionPreference = "Stop"
$obsidianRoot = Split-Path -Parent $PSScriptRoot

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

$env:OBSIDIAN_VAULT = $VaultPath

if (-not ($Organize -or $Daily -or $Link -or $Export)) {
    $Organize = $true
    $Daily = $true
    $Link = $true
}

if ($Organize) {
    $args = @((Join-Path $PSScriptRoot "organize-obsidian-vault.mjs"))
    foreach ($prefix in $OrganizeTargetPrefix) {
        $args += @("--target-prefix", $prefix)
    }
    foreach ($prefix in $OrganizeExcludePrefix) {
        $args += @("--exclude-prefix", $prefix)
    }
    if ($Write) { $args += "--write" }
    & node @args
    if ($LASTEXITCODE -ne 0) { throw "organize-obsidian-vault.mjs failed." }
}

if ($Daily) {
    $args = @((Join-Path $PSScriptRoot "daily-obsidian-maintenance.ps1"))
    if ($DailyDate) {
        $args += @("-Date", $DailyDate)
    }
    if ($Write) { $args += "-Write" }
    & powershell -ExecutionPolicy Bypass -File @args
    if ($LASTEXITCODE -ne 0) { throw "daily-obsidian-maintenance.ps1 failed." }
}

if ($Link) {
    $args = @((Join-Path $PSScriptRoot "link-obsidian-notes.mjs"))
    foreach ($prefix in $LinkTargetPrefix) {
        $args += @("--target-prefix", $prefix)
    }
    foreach ($prefix in $LinkExcludePrefix) {
        $args += @("--exclude-prefix", $prefix)
    }
    if ($Write) { $args += "--write" }
    & node @args
    if ($LASTEXITCODE -ne 0) { throw "link-obsidian-notes.mjs failed." }
}

if ($Export) {
    if (-not $ExportPath) {
        $ExportPath = Join-Path $obsidianRoot "results\real-vault-export.json"
    }

    $content = & node (Join-Path $PSScriptRoot "export-obsidian-vault.mjs")
    if ($LASTEXITCODE -ne 0) { throw "export-obsidian-vault.mjs failed." }
    Set-Content -Path $ExportPath -Value $content -Encoding utf8
    Write-Output "Exported vault snapshot to $ExportPath"
}
