# Native OMH source installer. Run from a trusted repository checkout.
[CmdletBinding()]
param([switch]$NoLaunch)
$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Install Node.js 22+ before running setup.'
}
& node -e 'if (+process.versions.node.split(".")[0]<22) process.exit(1)'
if ($LASTEXITCODE -ne 0) { throw 'Node.js 22+ required.' }
$Installer = Join-Path $Root 'scripts/install-native-runtime.mjs'
if (-not (Test-Path $Installer)) { throw 'A complete OMH checkout is required.' }
if (-not (Test-Path (Join-Path $Root 'frontend-next/dist/index.html'))) {
    Push-Location (Join-Path $Root 'frontend-next')
    try {
        & npm.cmd install --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    } finally { Pop-Location }
}
$Install = & node $Installer
if ($LASTEXITCODE -ne 0) { throw 'Native runtime installation failed.' }
& node $Installer --check | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Native runtime verification failed.' }
Write-Host "Native OMH installed: $Install"
if (-not $NoLaunch) {
    & node (Join-Path $Install 'scripts/omh-dashboard.mjs')
    exit $LASTEXITCODE
}
