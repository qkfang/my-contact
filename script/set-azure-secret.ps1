#Requires -Version 7.4
# Copies the shared Azure credential, secret AZURE-CREDENTIALS-<service principal>, to the AZURE_CREDENTIALS GitHub
# secret. It is never printed or saved. AZURE_CREDENTIALS_KEYVAULT is the Key Vault's resource ID (default: kv-mcm).
# environmentMode in .sdlc/config.json: 'single' sets the repository secret; 'env' sets the secret of the GitHub
# environment -Environment (default: defaultEnvironment), which is created if missing.
param([string]$Environment)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$root = Split-Path $PSScriptRoot
$config = Get-Content "$root/.sdlc/config.json" -Raw | ConvertFrom-Json
$configName = if ($Environment) { $Environment } else { $config.defaultEnvironment }
$target = $config.environments.$configName
if (-not $target) { throw "Environment '$configName' is not in .sdlc/config.json." }
if ($config.environmentMode -eq 'single' -and $configName -ne $config.defaultEnvironment) {
    throw "environmentMode in .sdlc/config.json is 'single'. Set it to 'env' to use environment '$configName'."
}
# Without environmentMode, -Environment decides.
$githubEnvironment = if ($config.environmentMode -eq 'env') { $configName } elseif (-not $config.environmentMode) { $Environment }
$name = $target.variables.AZURE_SERVICE_PRINCIPAL ?? $config.variables.AZURE_SERVICE_PRINCIPAL ?? 'sp-github-01'
$keyVaultId = $target.variables.AZURE_CREDENTIALS_KEYVAULT ?? $config.variables.AZURE_CREDENTIALS_KEYVAULT ??
    '/subscriptions/ec393ab8-9125-4b62-9772-2588207ebc95/resourceGroups/rg-my-common/providers/Microsoft.KeyVault/vaults/kv-mcm'
if ($keyVaultId -notmatch '^/subscriptions/([^/]+)/resourceGroups/[^/]+/providers/Microsoft\.KeyVault/vaults/([^/]+)$') {
    throw "AZURE_CREDENTIALS_KEYVAULT must be the Key Vault's full resource ID, /subscriptions/<id>/resourceGroups/<group>/providers/Microsoft.KeyVault/vaults/<name>, not '$keyVaultId'."
}
$vaultSubscription, $keyVault = $Matches[1], $Matches[2]
$secretName = "AZURE-CREDENTIALS-$name"

$value = az keyvault secret show --subscription $vaultSubscription --vault-name $keyVault --name $secretName --query value --output tsv | Out-String
# A parse error can quote the secret, so it is not shown.
try { $credentials = $value | ConvertFrom-Json } catch { $credentials = $null }
$missing = @('clientId', 'clientSecret', 'subscriptionId', 'tenantId' |
    Where-Object { $credentials.$_ -in $null, '', 'dummy' })
if ($missing) { throw "Secret '$secretName' in Key Vault '$keyVault' needs JSON with $($missing -join ', ')." }
if ($credentials.subscriptionId -ne (az account show --query id --output tsv)) {
    Write-Warning "Secret '$secretName' signs in to a different subscription than 'az account show'."
}

Push-Location $root
try {
    $repo = gh repo view --json nameWithOwner --jq .nameWithOwner
    $hasEnvironment = $false
    if ($githubEnvironment) {
        try {
            $hasEnvironment = $githubEnvironment -in @(gh api "repos/$repo/environments" --paginate --jq '.environments[].name')
            if (-not $hasEnvironment) {
                gh api --method PUT "repos/$repo/environments/$githubEnvironment" --silent
                $hasEnvironment = $true
            }
        } catch {
            Write-Warning "Could not create environment '$githubEnvironment', so a repository secret is used."
        }
    }
    $secretScope = @(if ($hasEnvironment) { '--env', $githubEnvironment })

    $credentials | ConvertTo-Json -Compress | gh secret set AZURE_CREDENTIALS @secretScope
    Write-Host "AZURE_CREDENTIALS now holds '$secretName' from Key Vault '$keyVault'."
} finally {
    Pop-Location
}
