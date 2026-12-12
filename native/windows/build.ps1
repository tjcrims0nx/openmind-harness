$ErrorActionPreference = 'Stop'
$locator = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$install = & $locator -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$install) { throw 'The Visual Studio x64 C++ build tools are required.' }
$out = Join-Path $PSScriptRoot '../../modules/bin'
New-Item -ItemType Directory -Force $out | Out-Null
Push-Location $out
try {
  $env:OMH_VCVARS = Join-Path $install 'VC\Auxiliary\Build\vcvars64.bat'
  $env:OMH_SOURCE = Join-Path $PSScriptRoot 'executor.cpp'
  & cmd.exe /d /c 'call "%OMH_VCVARS%" && cl /nologo /std:c++17 /EHsc /W4 /WX /MT /O2 /guard:cf /utf-8 "%OMH_SOURCE%" /Fe:omh-executor.exe /link /DYNAMICBASE /NXCOMPAT /guard:cf'
  if ($LASTEXITCODE -ne 0) { throw 'Could not build the Windows executor.' }
} finally { Pop-Location }
