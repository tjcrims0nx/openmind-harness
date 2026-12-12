# Disposable GitHub-hosted Windows acceptance. Run the same packaged entry
# point with a fresh local Users-group account and its own loaded profile.
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable hosted runner required' }
$name='omhqa'+[guid]::NewGuid().ToString('N').Substring(0,10)
$secret=ConvertTo-SecureString ('xA1!'+[guid]::NewGuid().ToString('N')) -AsPlainText -Force
$dir=Join-Path $env:ProgramData $name
$user=New-LocalUser -Name $name -Password $secret -AccountNeverExpires
try {
  # Secondary logon does not perform the first interactive sign-in.
  # Provision the actual Windows profile for the disposable SID first.
  Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using System.Text;
public static class OmhTestProfile {
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)]
  public static extern int CreateProfile(string sid, string name, StringBuilder path, uint size);
}
'@
  $profilePath=[Text.StringBuilder]::new(260)
  $hr=[OmhTestProfile]::CreateProfile($user.SID.Value,$name,$profilePath,260)
  if ($hr -ne 0 -and $hr -ne -2147024713){throw "CreateProfile failed ($hr)"}
  $users=(Get-LocalGroup -SID 'S-1-5-32-545').Name
  if(!(Get-LocalGroupMember $users | Where-Object SID -EQ $user.SID)){Add-LocalGroupMember -Group $users -Member $user}
  New-Item -ItemType Directory -Path "$dir/modules/bin","$dir/scripts","$dir/results" | Out-Null
  Copy-Item ./modules/bin/omh-executor.exe "$dir/modules/bin"
  Copy-Item ./modules/sandbox.mjs,./modules/linux-quota.mjs "$dir/modules"
  Copy-Item ./scripts/smoke-windows-execution.mjs "$dir/scripts"
  $node=(Get-Command node.exe).Source
  Copy-Item $node "$dir/node.exe"
  & icacls $dir /grant ("*"+$user.SID.Value+':(OI)(CI)(RX)') /Q | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Runner fixture ACL failed'}
  & icacls "$dir/results" /grant ("*"+$user.SID.Value+':(OI)(CI)(M)') /Q | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Runner result ACL failed'}
  @'
$ErrorActionPreference='Stop'
$log="$PSScriptRoot/results/test.log"
'Checking standard-user identity' | Set-Content $log
try {
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){exit 11}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$entry=Get-ItemProperty ("HKLM:/SOFTWARE/Microsoft/Windows NT/CurrentVersion/ProfileList/"+$sid)
$env:USERPROFILE=[Environment]::ExpandEnvironmentVariables($entry.ProfileImagePath)
$env:LOCALAPPDATA=Join-Path $env:USERPROFILE 'AppData/Local'
$env:APPDATA=Join-Path $env:USERPROFILE 'AppData/Roaming'
$env:TEMP=Join-Path $env:LOCALAPPDATA Temp
$env:TMP=$env:TEMP
New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
Remove-Item Env:OMH_WINDOWS_TEST_PROBE -ErrorAction SilentlyContinue
'Starting Windows smoke under the standard account' | Add-Content $log
& "$PSScriptRoot/node.exe" "$PSScriptRoot/scripts/smoke-windows-execution.mjs" 2>&1 | Out-File -Append $log
exit $LASTEXITCODE
} catch {
 $_.Exception.Message | Add-Content $log
 exit 13
}
'@ | Set-Content "$dir/check.ps1"
  $credential=[pscredential]::new("$env:COMPUTERNAME\$name",$secret)
  $process=Start-Process "$env:SystemRoot/System32/WindowsPowerShell/v1.0/powershell.exe" -Credential $credential -LoadUserProfile -WorkingDirectory $dir -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',"$dir/check.ps1") -PassThru
  if(!$process.WaitForExit(120000)){ $process.Kill(); throw 'Standard user smoke timed out' }
  if(Test-Path "$dir/results/test.log"){Get-Content "$dir/results/test.log"}
  if($process.ExitCode -ne 0){throw "Standard user acceptance failed ($($process.ExitCode))"}
} finally {
  Remove-LocalUser -Name $name
  if(Test-Path $dir){Remove-Item -Recurse -Force $dir}
}
