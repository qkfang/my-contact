#Requires -Version 7.4
# Gives a service principal Contributor and User Access Administrator on a resource group.
# -ResourceGroup and -ServicePrincipal default to the values in .sdlc/config.json, of the default environment or -Environment.
# The service principal is sp-github-01 if neither names one.
param(
    [string]$ResourceGroup,
    [string]$ServicePrincipal,
    [string]$Environment
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$configFile = Join-Path (Split-Path $PSScriptRoot) '.sdlc/config.json'
if (($Environment -or -not ($ResourceGroup -and $ServicePrincipal)) -and (Test-Path $configFile)) {
    $config = Get-Content $configFile -Raw | ConvertFrom-Json
    $configName = if ($Environment) { $Environment } else { $config.defaultEnvironment }
    $target = $config.environments.$configName
    if (-not $target) { throw "Environment '$configName' is not in .sdlc/config.json." }
    if (-not $ResourceGroup) { $ResourceGroup = $target.resourceGroup }
    if (-not $ServicePrincipal) {
        $ServicePrincipal = $target.variables.AZURE_SERVICE_PRINCIPAL ?? $config.variables.AZURE_SERVICE_PRINCIPAL
    }
} elseif ($Environment) {
    throw '-Environment needs .sdlc/config.json.'
}
if (-not $ResourceGroup) { throw 'Pass -ResourceGroup, or set it in .sdlc/config.json.' }
if (-not $ServicePrincipal) { $ServicePrincipal = 'sp-github-01' }

if ((az group exists --name $ResourceGroup) -eq 'false') {
    throw "Resource group $ResourceGroup does not exist. Create or deploy it first."
}
$scope = az group show --name $ResourceGroup --query id --output tsv

$ids = @(az ad sp list --display-name $ServicePrincipal --query "[?displayName=='$ServicePrincipal'].id" --output tsv)
if ($ids.Count -eq 0) { throw "No service principal is named '$ServicePrincipal'. Create it first." }
if ($ids.Count -gt 1) { throw "More than one service principal is named '$ServicePrincipal'. Use a unique name." }
$objectId = $ids[0]

# The portal option "all roles except privileged administrator roles":
# Owner, User Access Administrator and Role Based Access Control Administrator cannot be assigned or removed.
$privileged = '8e3af657-a8ff-443c-a75c-2fe8c4bcb635, 18d7d88d-d35e-4fb5-a5c3-7773c20a72d9, f58310d9-a9f6-439a-9e8d-f62e7b41a168'
$attribute = 'Microsoft.Authorization/roleAssignments:RoleDefinitionId'
# Keep it on one line: on Windows, az is a batch file, which cuts an argument at a line break.
$condition = "((!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'})) OR (@Request[$attribute] ForAnyOfAllValues:GuidNotEquals {$privileged})) AND ((!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) OR (@Resource[$attribute] ForAnyOfAllValues:GuidNotEquals {$privileged}))"

function Get-Assignment([string]$Role) {
    az role assignment list --role $Role --scope $scope --query "[?principalId=='$objectId']" --output json | ConvertFrom-Json
}

$assignee = '--assignee-object-id', $objectId, '--assignee-principal-type', 'ServicePrincipal', '--scope', $scope

if (-not (Get-Assignment 'Contributor')) {
    az role assignment create --role Contributor @assignee --output none
}

$access = Get-Assignment 'User Access Administrator'
if (-not $access) {
    az role assignment create --role 'User Access Administrator' @assignee `
        --condition $condition --condition-version '2.0' --output none
} elseif (("$($access.condition)" -replace '\s') -ne ($condition -replace '\s')) {
    throw "'$ServicePrincipal' already has User Access Administrator on $ResourceGroup with no condition or a different one. Kept it. Check it in the portal: resource group > Access control (IAM) > Role assignments."
}

$other = az role assignment list --scope $scope --include-inherited --output json | ConvertFrom-Json |
    Where-Object {
        $_.principalId -eq $objectId -and (
            $_.roleDefinitionName -in 'Owner', 'Role Based Access Control Administrator' -or
            ($_.roleDefinitionName -eq 'User Access Administrator' -and $_.scope -ne $scope))
    }
if ($other) {
    Write-Warning "'$ServicePrincipal' also has $($other.roleDefinitionName -join ', '), which the condition does not limit."
}

Write-Host "'$ServicePrincipal' roles on ${ResourceGroup}:"
az role assignment list --scope $scope --query "[?principalId=='$objectId'].{Role:roleDefinitionName, Condition:conditionVersion}" --output table
