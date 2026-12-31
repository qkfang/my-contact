#Requires -Version 7
<#
.SYNOPSIS
Creates the access token with which agents use the app on this computer over MCP.

.DESCRIPTION
Saves the token in .env, which Git ignores, as MYCT_LOCAL_MCP_TOKEN, and sets that environment
variable for this shell and, on Windows, for your user, so that .mcp.json sends it. A token that
.env already has is kept. -New replaces it. The deployed app never accepts this token.

.EXAMPLE
./script/set-mcp-token.ps1
#>
[CmdletBinding()]
param([switch]$New)

$ErrorActionPreference = 'Stop'
$name = 'MYCT_LOCAL_MCP_TOKEN'
$envFile = Join-Path $PSScriptRoot '..' '.env'
$lines = @(if (Test-Path $envFile) { Get-Content $envFile })
$token = if (-not $New) {
    $lines | ForEach-Object { if ($_ -match "^\s*$name\s*=\s*(\S+)") { $Matches[1] } } | Select-Object -Last 1
}
if (-not $token) {
    $token = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    @($lines -notmatch "^\s*$name\s*=") + "$name=$token" | Set-Content $envFile
}

Set-Item "env:$name" $token
if ($IsWindows -and [Environment]::GetEnvironmentVariable($name, 'User') -cne $token) {
    [Environment]::SetEnvironmentVariable($name, $token, 'User')
    Write-Host "Saved $name. Close every VS Code window, then open VS Code again."
}
