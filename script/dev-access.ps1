#Requires -Version 7
<#
.SYNOPSIS
Lets the app on this computer work with the data in Azure, or removes that access again.
.DESCRIPTION
The stores normally accept only the web app. Enable adds this computer's public IP address to
their firewalls, assigns data roles to you, and saves the settings in src/web/.env, which Git
ignores. Cosmos DB takes several minutes to apply firewall changes. Always disable access when
you are done.

Disable also removes the read-only access from your IP address. Run deploy/deploy.ps1 to restore it.
.EXAMPLE
./script/dev-access.ps1 -Enable
.EXAMPLE
./script/dev-access.ps1 -Disable
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory, ParameterSetName = 'Enable')][switch]$Enable,
    [Parameter(Mandatory, ParameterSetName = 'Disable')][switch]$Disable,
    [string]$ResourceGroup = 'rg-my-contact',
    [string]$Storage = 'stgmct',
    [string]$Cosmos = 'cosmos-mct'
)

$ErrorActionPreference = 'Stop'

function Invoke-Az {
    $output = az @args --only-show-errors
    if ($LASTEXITCODE -ne 0) { throw "az $($args[0..2] -join ' ') failed" }
    $output
}

$envFile = Join-Path $PSScriptRoot '..' 'src' 'web' '.env'
$me = Invoke-Az ad signed-in-user show --query id -o tsv
$storageId = Invoke-Az storage account show --name $Storage --resource-group $ResourceGroup --query id -o tsv
$blobRole = 'Storage Blob Data Contributor'
$cosmosRole = '00000000-0000-0000-0000-000000000002'

if ($Enable) {
    $ip = (Invoke-RestMethod 'https://api.ipify.org').Trim()
    Invoke-Az role assignment create --assignee-object-id $me --assignee-principal-type User --role $blobRole --scope $storageId -o none
    Invoke-Az cosmosdb sql role assignment create --account-name $Cosmos --resource-group $ResourceGroup --principal-id $me --role-definition-id $cosmosRole --scope '/' -o none
    Invoke-Az storage account network-rule add --account-name $Storage --resource-group $ResourceGroup --ip-address $ip -o none
    Invoke-Az cosmosdb update --name $Cosmos --resource-group $ResourceGroup --ip-range-filter $ip -o none

    $cosmosEndpoint = Invoke-Az cosmosdb show --name $Cosmos --resource-group $ResourceGroup --query documentEndpoint -o tsv
    # For creating a new user's containers.
    $databaseId = Invoke-Az cosmosdb sql database show --account-name $Cosmos --resource-group $ResourceGroup --name contacts --query id -o tsv
    $location = Invoke-Az group show --name $ResourceGroup --query location -o tsv
    $blobEndpoint = Invoke-Az storage account show --name $Storage --resource-group $ResourceGroup --query primaryEndpoints.blob -o tsv
    # Signing in as yourself in Azure and on this computer then shows the same contacts.
    Set-Content $envFile @(
        "AZURE_COSMOS_ENDPOINT=$cosmosEndpoint"
        "AZURE_COSMOS_DATABASE_ID=$databaseId"
        "AZURE_LOCATION=$location"
        "AZURE_BLOB_ENDPOINT=$blobEndpoint"
        "LOCAL_USER_ID=$me"
    )
    Write-Host "Access enabled for $ip. Run dev-access.ps1 -Disable when you are done."
}
else {
    Remove-Item $envFile -ErrorAction SilentlyContinue
    foreach ($id in Invoke-Az role assignment list --assignee $me --role $blobRole --scope $storageId --query '[].id' -o tsv) {
        Invoke-Az role assignment delete --ids $id -o none
    }
    $assignments = Invoke-Az cosmosdb sql role assignment list --account-name $Cosmos --resource-group $ResourceGroup -o json | ConvertFrom-Json
    foreach ($assignment in $assignments | Where-Object { $_.principalId -eq $me -and $_.roleDefinitionId.EndsWith($cosmosRole) }) {
        Invoke-Az cosmosdb sql role assignment delete --account-name $Cosmos --resource-group $ResourceGroup --role-assignment-id $assignment.name --yes -o none
    }
    # Removes every IP rule, so an address from an earlier session cannot stay behind.
    foreach ($rule in Invoke-Az storage account network-rule list --account-name $Storage --resource-group $ResourceGroup --query 'ipRules[].ipAddressOrRange' -o tsv) {
        Invoke-Az storage account network-rule remove --account-name $Storage --resource-group $ResourceGroup --ip-address $rule -o none
    }
    # The CLI cannot clear the Cosmos DB IP rules from PowerShell on Windows, which drops empty arguments.
    $cosmosId = Invoke-Az cosmosdb show --name $Cosmos --resource-group $ResourceGroup --query id -o tsv
    $body = New-TemporaryFile
    try {
        '{ "properties": { "ipRules": [] } }' | Set-Content $body
        Invoke-Az rest --method patch --url "https://management.azure.com${cosmosId}?api-version=2024-05-15" --body "@$body" -o none
    }
    finally { Remove-Item $body }
    do {
        Start-Sleep -Seconds 15
        $state = Invoke-Az cosmosdb show --name $Cosmos --resource-group $ResourceGroup --query provisioningState -o tsv
    } while ($state -eq 'Updating')
    if ($state -ne 'Succeeded') { throw "Cosmos DB firewall update ended as $state" }
    Write-Host 'Access removed.'
}
