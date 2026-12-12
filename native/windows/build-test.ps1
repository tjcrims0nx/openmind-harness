$ErrorActionPreference='Stop'
$locator=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$install=& $locator -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$env:OMH_VCVARS=Join-Path $install 'VC\Auxiliary\Build\vcvars64.bat'
$env:OMH_SOURCE=Join-Path $PSScriptRoot 'quota-test.cpp'
$dir=Join-Path $env:ProgramData ('omh-acceptance-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $dir | Out-Null
Push-Location $dir
try {
  & cmd.exe /d /c 'call "%OMH_VCVARS%" && cl /nologo /EHsc /W4 /WX /MT /O2 "%OMH_SOURCE%" /Fe:probe.exe /link /APPCONTAINER'
  if ($LASTEXITCODE -ne 0) { throw 'Acceptance fixture build failed' }
  $env:OMH_SOURCE=Join-Path $PSScriptRoot 'acceptance-driver.cpp'
  & cmd.exe /d /c 'call "%OMH_VCVARS%" && cl /nologo /std:c++17 /EHsc /W4 /WX /MT /O2 "%OMH_SOURCE%" /Fe:acceptance-driver.exe'
  if ($LASTEXITCODE -ne 0) { throw 'Containment fixture build failed' }
  & icacls . /grant '*S-1-5-11:(OI)(CI)(RX)' '*S-1-15-2-1:(OI)(CI)(RX)' '*S-1-15-2-2:(OI)(CI)(RX)' /T
  if ($LASTEXITCODE -ne 0) { throw 'Could not grant read access to acceptance fixture' }
  "OMH_WINDOWS_TEST_PROBE=$(Join-Path $dir 'probe.exe')" >> $env:GITHUB_ENV
} finally { Pop-Location }
