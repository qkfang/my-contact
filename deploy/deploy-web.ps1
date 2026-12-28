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
    foreach ($item in 'server.js', 'package.json', 'package-lock.json', 'lib', 'public', 'scripts') {
        Copy-Item (Join-Path $project $item) $work -Recurse
    }
    # Installs the Linux builds of the image and face recognition libraries, from any computer.
    npm ci --omit=dev --os=linux --cpu=x64 --libc=glibc --ignore-scripts --no-audit --no-fund --prefix $work
    if ($LASTEXITCODE -ne 0) { throw 'Installing packages failed' }
    # onnxruntime ships every platform in one package.
    $runtimes = Join-Path $work 'node_modules' 'onnxruntime-node' 'bin' 'napi-v6'
    Get-ChildItem $runtimes -Directory | Where-Object Name -ne 'linux' | Remove-Item -Recurse -Force
    Remove-Item (Join-Path $runtimes 'linux' 'arm64') -Recurse -Force -ErrorAction SilentlyContinue

    # Face models already downloaded on this computer are reused after checking their hashes.
    $models = Join-Path $work 'models'
    if (Test-Path (Join-Path $project 'models')) { Copy-Item (Join-Path $project 'models') $models -Recurse }
    node (Join-Path $work 'scripts' 'fetch-models.js') $models
    if ($LASTEXITCODE -ne 0) { throw 'Downloading face models failed' }
    Remove-Item (Join-Path $work 'scripts') -Recurse

    # Zip files hold times without a time zone, and the server reads them as UTC.
    $time = [DateTime]::SpecifyKind([DateTime]::UtcNow.AddMinutes(-1), 'Local')
    Get-ChildItem $work -Recurse -Force | ForEach-Object { $_.LastWriteTime = $time }

    Compress-Archive -Path (Join-Path $work '*') -DestinationPath $package
    az webapp deploy --resource-group $ResourceGroup --name $WebName --src-path $package --type zip --clean true --output none
    if ($LASTEXITCODE -ne 0) { throw 'Deployment failed. See: az webapp log startup show' }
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
