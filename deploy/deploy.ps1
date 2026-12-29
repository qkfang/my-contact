#Requires -Version 7
<#
.SYNOPSIS
Deploys the Azure resources in infra/ to the current subscription.
.DESCRIPTION
When a person runs this script, the Entra app registration is created and linked to the web
app, which needs permission to manage app registrations. The person also gets read-only access
to Cosmos DB and Blob Storage from their current IP address. Run it again after your IP address
changes. Their run also creates the custom role that lets the app create containers, which needs
Owner or User Access Administrator.

A service principal, as in GitHub Actions, leaves the registration alone and reads its client ID
from the web app, and only assigns the role, so a person has to run this script first. It gets no
access, and closes the data stores to everything but the app unless READER_PRINCIPAL_ID and
READER_IP_ADDRESS are set.
#>
param(
    [string]$ResourceGroup = 'rg-my-contact',
    [string]$Location = 'australiaeast',
    [string]$WebName = 'web-mct'
)

$ErrorActionPreference = 'Stop'
$infra = Join-Path $PSScriptRoot '..' 'infra'
$entraScript = Join-Path $PSScriptRoot 'entra-app.ps1'
$timer = [Diagnostics.Stopwatch]::StartNew()
$states = @{}

function Write-Step([string]$Text) {
    Write-Host "[$($timer.Elapsed.ToString('hh\:mm\:ss'))] $Text"
}

# Prints each resource that changed state, including those inside Bicep modules.
function Show-Operations([string]$Group, [string]$Deployment) {
    $operations = az deployment operation group list --resource-group $Group --name $Deployment --output json |
        ConvertFrom-Json
    foreach ($operation in $operations.properties) {
        if ($operation.provisioningOperation -ne 'Create') { continue }
        $resource = $operation.targetResource
        if ($resource.resourceType -eq 'Microsoft.Resources/deployments' -and $resource.id -like '*/resourceGroups/*') {
            Show-Operations ($resource.id -split '/')[4] $resource.resourceName
        }
        if ($states[$resource.id] -ne $operation.provisioningState) {
            $states[$resource.id] = $operation.provisioningState
            $script:changed = $true
            Write-Step "$($operation.provisioningState) $($resource.resourceType) $($resource.resourceName)"
        }
    }
}

az group create --name $ResourceGroup --location $Location --output none
if ($LASTEXITCODE -ne 0) { throw 'Resource group creation failed' }

$userType = az account show --query user.type --output tsv
if ($LASTEXITCODE -ne 0) { throw 'Account lookup failed' }
$person = $userType -eq 'user'

$previous = @{
    ENTRA_CLIENT_ID     = $env:ENTRA_CLIENT_ID
    READER_PRINCIPAL_ID = $env:READER_PRINCIPAL_ID
    READER_IP_ADDRESS   = $env:READER_IP_ADDRESS
    CREATE_ROLES        = $env:CREATE_ROLES
}
try {
    if ($person) {
        $env:CREATE_ROLES = 'true'
        $env:READER_PRINCIPAL_ID = az ad signed-in-user show --query id --output tsv
        if ($LASTEXITCODE -ne 0) { throw 'User lookup failed' }
        $env:READER_IP_ADDRESS = (Invoke-RestMethod 'https://api.ipify.org').Trim()
    }

    # A client ID that is set already is used as it is.
    $manageEntra = $person -and -not $env:ENTRA_CLIENT_ID
    if ($manageEntra) {
        $env:ENTRA_CLIENT_ID = & $entraScript -Name $WebName
    }
    elseif (-not $env:ENTRA_CLIENT_ID) {
        $env:ENTRA_CLIENT_ID = az webapp config appsettings list --resource-group $ResourceGroup --name $WebName `
            --query "[?name=='ENTRA_CLIENT_ID'].value | [0]" --output tsv
        if ($LASTEXITCODE -ne 0 -or -not $env:ENTRA_CLIENT_ID) { throw 'Run deploy.ps1 yourself first, to create the app registration.' }
    }

    Write-Step "Deploying to $ResourceGroup"
    az deployment group create --resource-group $ResourceGroup --name main `
        --template-file (Join-Path $infra 'main.bicep') `
        --parameters (Join-Path $infra 'main.bicepparam') `
        --no-wait --output none --only-show-errors
    if ($LASTEXITCODE -ne 0) { throw 'Bicep deployment failed' }
}
finally {
    foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name]) }
}

do {
    Start-Sleep -Seconds 10
    $state = az deployment group show --resource-group $ResourceGroup --name main --query properties.provisioningState --output tsv
    if ($LASTEXITCODE -ne 0) { throw 'Deployment lookup failed' }
    $script:changed = $false
    Show-Operations $ResourceGroup main
    if (-not $script:changed) { Write-Step "Deployment $state" }
} until ($state -in 'Succeeded', 'Failed', 'Canceled')

if ($state -ne 'Succeeded') {
    az deployment group show --resource-group $ResourceGroup --name main --query properties.error
    throw "Bicep deployment ended as $state"
}

$outputs = az deployment group show --resource-group $ResourceGroup --name main --query properties.outputs --output json |
    ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Reading deployment outputs failed' }

if ($manageEntra) {
    & $entraScript -Name $WebName -HostName $outputs.webHostName.value -ManagedIdentityPrincipalId $outputs.appPrincipalId.value | Out-Null
}

Write-Host "Infrastructure ready: https://$($outputs.webHostName.value)"
