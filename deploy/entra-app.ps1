#Requires -Version 7
<#
.SYNOPSIS
Creates or updates the Entra app registration used for sign-in. Prints its client ID.
.DESCRIPTION
The app has no client secret. It trusts the web app's managed identity through a
federated credential. Only users assigned to the enterprise app can sign in; the
person who runs this script is assigned when it creates the app.
#>
param(
    [string]$Name = 'web-mct',
    [string]$HostName,
    [string]$ManagedIdentityPrincipalId
)

$ErrorActionPreference = 'Stop'

function Invoke-Az {
    $output = az @args
    if ($LASTEXITCODE -ne 0) { throw "az $($args[0..2] -join ' ') failed" }
    $output
}

function Invoke-Graph([string]$Method, [string]$Path, $Body) {
    $file = New-TemporaryFile
    try {
        $Body | ConvertTo-Json -Depth 8 | Set-Content $file
        Invoke-Az rest --method $Method --url "https://graph.microsoft.com/v1.0/$Path" --headers 'Content-Type=application/json' --body "@$file" --only-show-errors | Out-Null
    }
    finally { Remove-Item $file }
}

$app = Invoke-Az ad app list --filter "displayName eq '$Name'" -o json | ConvertFrom-Json
if (@($app).Count -gt 1) { throw "More than one app registration is named '$Name'." }
if (-not $app) {
    $app = Invoke-Az ad app create --display-name $Name --sign-in-audience AzureADMyOrg -o json | ConvertFrom-Json
}

$sp = Invoke-Az ad sp list --filter "appId eq '$($app.appId)'" -o json | ConvertFrom-Json
if (-not $sp) {
    $sp = Invoke-Az ad sp create --id $app.appId -o json | ConvertFrom-Json
    $me = Invoke-Az ad signed-in-user show --query id -o tsv
    Invoke-Graph PATCH "servicePrincipals/$($sp.id)" @{ appRoleAssignmentRequired = $true }
    Invoke-Graph POST "servicePrincipals/$($sp.id)/appRoleAssignedTo" @{
        principalId = $me
        resourceId  = $sp.id
        appRoleId   = '00000000-0000-0000-0000-000000000000'
    }
}

if ($HostName) {
    # App Service authentication asks for an ID token along with the authorization code.
    Invoke-Graph PATCH "applications/$($app.id)" @{
        web = @{
            redirectUris          = @("https://$HostName/.auth/login/aad/callback")
            implicitGrantSettings = @{ enableIdTokenIssuance = $true; enableAccessTokenIssuance = $false }
        }
    }
}

if ($ManagedIdentityPrincipalId) {
    $existing = Invoke-Az ad app federated-credential list --id $app.appId -o json | ConvertFrom-Json
    $subjects = @($existing | ForEach-Object subject)
    if ($subjects -notcontains $ManagedIdentityPrincipalId) {
        $tenant = Invoke-Az account show --query tenantId -o tsv
        Invoke-Graph POST "applications/$($app.id)/federatedIdentityCredentials" @{
            name      = "managed-identity-$($subjects.Count + 1)"
            issuer    = "https://login.microsoftonline.com/$tenant/v2.0"
            subject   = $ManagedIdentityPrincipalId
            audiences = @('api://AzureADTokenExchange')
        }
    }
}

$app.appId
