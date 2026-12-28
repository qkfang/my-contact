#Requires -Version 7
<#
.SYNOPSIS
Packages the web app in src/web and deploys it to Azure App Service.
#>
param(
    [string]$ResourceGroup = 'rg-my-contact',
    [string]$WebName = 'web-mct'
)

$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot '..' 'src' 'web'
$work = Join-Path ([IO.Path]::GetTempPath()) "$WebName-$([guid]::NewGuid().ToString('N'))"
$package = "$work.zip"

try {
    New-Item -ItemType Directory $work | Out-Null
    foreach ($item in 'server.js', 'package.json', 'package-lock.json', 'lib', 'public') {
        Copy-Item (Join-Path $project $item) $work -Recurse
    }
    # Every dependency is plain JavaScript, so packages installed on Windows run on Linux too.
    npm ci --omit=dev --no-audit --no-fund --prefix $work
    if ($LASTEXITCODE -ne 0) { throw 'Installing packages failed' }

    Compress-Archive -Path (Join-Path $work '*') -DestinationPath $package
    az webapp deploy --resource-group $ResourceGroup --name $WebName --src-path $package --type zip --clean true --output none
    if ($LASTEXITCODE -ne 0) { throw 'Deployment failed' }
}
finally {
    Remove-Item $work, $package -Recurse -Force -ErrorAction SilentlyContinue
}

$hostName = az webapp show --resource-group $ResourceGroup --name $WebName --query defaultHostName --output tsv
if ($LASTEXITCODE -ne 0) { throw 'Web app lookup failed' }

# Healthy means sign-in is on, and the app can reach Cosmos DB and Blob Storage.
foreach ($attempt in 1..20) {
    try {
        $status = (Invoke-WebRequest "https://$hostName/healthz" -SkipHttpErrorCheck -TimeoutSec 60).StatusCode
    }
    catch {
        # Timeouts are normal while the app starts.
        $status = $_.Exception.Message
    }
    if ($status -eq 200) {
        Write-Host "Web app ready: https://$hostName"
        exit 0
    }
    Start-Sleep -Seconds 15
}
throw "The web app did not become healthy. Last result: $status"
