#Requires -Version 7
<#
.SYNOPSIS
Runs the web app on this computer against the data in Azure.

.DESCRIPTION
Uses your "az login". What you change here is saved in Cosmos DB and Blob Storage, so it
also shows in the deployed app. When this computer has no access yet, or its IP address was
removed from the firewalls, dev-access.ps1 -Enable runs first, which takes several minutes.
Access stays open after the app stops. Remove it with dev-access.ps1 -Disable.
AI agents on this computer can use the token that set-mcp-token.ps1 keeps in .env.
The script keeps running: an app that stops, for example because the port is in use, is
started again after 5 seconds. Press Ctrl+C to stop.

.EXAMPLE
./script/run.ps1
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 65535)][int]$Port = 3000,
    [string]$ResourceGroup = 'rg-my-contact',
    [string]$Storage = 'stgmct',
    [string]$Cosmos = 'cosmos-mct'
)

$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..' 'src' 'web'

function Invoke-Tool([string]$Name) {
    & $Name @args
    if ($LASTEXITCODE -ne 0) { throw "Command failed: $Name $($args[0..2] -join ' ')" }
}

$ip = (Invoke-RestMethod 'https://api.ipify.org').Trim()
$allowed = (Test-Path (Join-Path $source '.env')) -and
    $ip -in (Invoke-Tool az cosmosdb show --name $Cosmos --resource-group $ResourceGroup `
        --query 'ipRules[].ipAddressOrRange' --output tsv --only-show-errors) -and
    $ip -in (Invoke-Tool az storage account network-rule list --account-name $Storage --resource-group $ResourceGroup `
        --query 'ipRules[].ipAddressOrRange' --output tsv --only-show-errors)
if (-not $allowed) {
    Write-Host 'Opening access to the data in Azure...'
    & (Join-Path $PSScriptRoot 'dev-access.ps1') -Enable -ResourceGroup $ResourceGroup -Storage $Storage -Cosmos $Cosmos
}

& (Join-Path $PSScriptRoot 'set-mcp-token.ps1')

# npm.ps1 loses the arguments when called through a variable.
$npm = @(Get-Command npm -CommandType Application)[0].Source
$previousPort = $env:PORT
Push-Location $source
try {
    if (-not (Test-Path node_modules)) { Invoke-Tool $npm ci }
    Invoke-Tool $npm run models
    $env:PORT = $Port
    Write-Host "Open http://localhost:$Port (changes are saved in Azure). Press Ctrl+C to stop."
    while ($true) {
        & $npm start
        Write-Warning "The app stopped (exit code $LASTEXITCODE). Starting it again in 5 seconds. Press Ctrl+C to stop."
        Start-Sleep -Seconds 5
    }
}
finally {
    $env:PORT = $previousPort
    Pop-Location
}
