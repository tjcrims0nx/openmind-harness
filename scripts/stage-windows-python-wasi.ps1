$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$root = Join-Path $env:RUNNER_TEMP ('omh-wasi-' + [guid]::NewGuid().ToString('N'))
$target = Join-Path $desktop 'python-wasi-runtime'
$manifest = Join-Path $desktop 'python-wasi-manifest.json'
if ((Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $manifest)) { throw 'Existing WASI build output' }

function Fetch-Zip([string]$Url, [string]$Hash, [string]$Destination) {
  $zip = "$Destination.zip"
  Invoke-WebRequest -Uri $Url -OutFile $zip
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Hash) { throw 'WASI input archive checksum mismatch' }
  Expand-Archive -LiteralPath $zip -DestinationPath $Destination
}
New-Item -ItemType Directory -Path $root,$target | Out-Null
try {
  Fetch-Zip 'https://github.com/brettcannon/cpython-wasi-build/releases/download/v3.13.17/python-3.13.17-wasi_sdk-24.zip' 'ceec2512d4bf2d2377a4791603e9879329c9b6aa0e7514a19ef827cdefe3b274' (Join-Path $root 'python')
  Fetch-Zip 'https://github.com/bytecodealliance/wasmtime/releases/download/v48.0.11/wasmtime-v48.0.11-x86_64-windows-c-api.zip' 'ac85fed2dc7cfed8daab447afc436968e1ac18028a03ae39fd4d33ebd4c4c06d' (Join-Path $root 'wasmtime')
  $api = Join-Path $root 'wasmtime/wasmtime-v48.0.11-x86_64-windows-c-api'
  $python = Join-Path $root 'python'
  Copy-Item -LiteralPath (Join-Path $python 'lib') -Destination (Join-Path $target 'lib') -Recurse
  # CPython uses this directory as a prefix landmark. Keep it through packaging,
  # even when the statically linked WASI build has no loadable extensions.
  $platformLib = Join-Path $target 'lib/python3.13/lib-dynload'
  New-Item -ItemType Directory -Path $platformLib -Force | Out-Null
  'CPython standard library path landmark. No loadable extensions are provided here.' |
    Set-Content -LiteralPath (Join-Path $platformLib 'omh-wasi-platform-landmark.txt') -Encoding ASCII
  Copy-Item -LiteralPath (Join-Path $python 'python.wasm') -Destination $target
  Copy-Item -LiteralPath (Join-Path $api 'lib/wasmtime.dll') -Destination $target
  Copy-Item -LiteralPath (Join-Path $python 'LICENSE') -Destination (Join-Path $target 'PYTHON-LICENSE.txt')
  Copy-Item -LiteralPath (Join-Path $api 'LICENSE') -Destination (Join-Path $target 'WASMTIME-LICENSE.txt')
  '201 RCDATA "runtime.cwasm"' | Set-Content -LiteralPath (Join-Path $root 'runtime.rc') -Encoding ASCII
  $vs = Join-Path ${env:ProgramFiles} 'Microsoft Visual Studio/2022/Enterprise/VC/Auxiliary/Build/vcvars64.bat'
  if (-not (Test-Path -LiteralPath $vs)) { throw 'Windows C++ toolchain unavailable' }
  $compile = Join-Path $root 'compile.cmd'
  @"
@echo off
call "$vs"
if errorlevel 1 exit /b 1
pushd "$root"
copy /y "$api\lib\wasmtime.dll" . >nul
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /EHsc /W4 /WX /DOMH_WASI_BUILD_IMAGE /I"$api\include" "$desktop\native\python-wasi.cpp" "$api\lib\wasmtime.dll.lib" /Fe:"$root\compile-image.exe" /Fo:"$root\compile-image.obj"
if errorlevel 1 exit /b 1
compile-image.exe "$target\python.wasm" runtime.cwasm
if errorlevel 1 goto image_failed
rc /nologo /fo "runtime.res" "runtime.rc"
if errorlevel 1 exit /b 1
popd
cl /nologo /std:c++17 /EHsc /W4 /WX /DOMH_WASI_EMBEDDED_IMAGE /I"$api\include" "$desktop\native\python-wasi.cpp" "$root\runtime.res" "$api\lib\wasmtime.dll.lib" /Fe:"$target\python-wasi.exe" /Fo:"$root\python-wasi.obj"
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /EHsc /W4 /WX /D_WIN32_WINNT=0x0A00 "$desktop\native\python-wasi-job.cpp" /Fe:"$target\python-wasi-job.exe" /Fo:"$root\python-wasi-job.obj"
exit /b %ERRORLEVEL%
:image_failed
echo CPython image compiler failed; stage %ERRORLEVEL%
exit /b 1
"@ | Set-Content -LiteralPath $compile -Encoding ASCII
  & cmd.exe /d /c $compile
  if ($LASTEXITCODE -ne 0) { throw 'WASI runtime compilation failed' }
  & python (Join-Path $PSScriptRoot 'check-python-wasi.py') (Join-Path $target 'python-wasi-job.exe') (Join-Path $target 'python.wasm') (Join-Path $target 'lib')
  if ($LASTEXITCODE -ne 0) { throw 'Job-contained production WASI proof failed' }
  & node (Join-Path $desktop 'stage-python-wasi-manifest.cjs')
  if ($LASTEXITCODE -ne 0) { throw 'WASI runtime manifest generation failed' }
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force
}
