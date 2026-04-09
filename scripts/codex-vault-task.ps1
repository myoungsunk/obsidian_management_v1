param(
    [string]$VaultPath,
    [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)]
    [string[]]$PromptParts
)

$ErrorActionPreference = "Stop"
$toolRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$prompt = ($PromptParts -join " ").Trim()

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

if ([string]::IsNullOrWhiteSpace($prompt)) {
    throw "A Codex prompt is required."
}

$env:OBSIDIAN_VAULT = $VaultPath

Push-Location $VaultPath
try {
    & codex exec `
        --cd . `
        --add-dir $toolRoot `
        --sandbox workspace-write `
        --ask-for-approval never `
        $prompt
}
finally {
    Pop-Location
}
