param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Button,
  [string]$Selection
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Wait-ForOne($query, [string]$stage) {
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  do {
    $matches = @(& $query)
    if ($matches.Count -gt 1) { throw "Ambiguous native $stage" }
    if ($matches.Count -eq 1) { return $matches[0] }
    Start-Sleep -Milliseconds 120
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "Native $stage not found"
}

$processCondition = [System.Windows.Automation.PropertyCondition]::new(
  [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $AppPid
)
$dialog = Wait-ForOne {
  $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
    [System.Windows.Automation.TreeScope]::Children, $processCondition
  )
  foreach ($window in $windows) {
    try {
      if ($window.Current.Name -ceq $Title -and -not $window.Current.IsOffscreen) { $window }
    } catch [System.Windows.Automation.ElementNotAvailableException] {}
  }
} 'dialog'
if ($Selection) {
  $editType = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  $field = Wait-ForOne {
    foreach ($item in $dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editType)) {
      if (-not $item.Current.IsOffscreen -and $item.Current.IsEnabled -and
          ($item.Current.AutomationId -in @('1001','1148') -or $item.Current.Name -match '^File name:?$')) { $item }
    }
  } 'filename field'
  $value = [System.Windows.Automation.ValuePattern]$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  if ($value.Current.IsReadOnly) { throw 'Native filename field is read-only' }
  $value.SetValue($Selection)
  if ($value.Current.Value -cne $Selection) { throw 'Native filename field did not retain the path' }
}
$buttonType = [System.Windows.Automation.PropertyCondition]::new(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Button
)
$control = Wait-ForOne {
  foreach ($item in $dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants, $buttonType)) {
    if ($item.Current.Name.Replace('&','') -ceq $Button -and $item.Current.IsEnabled -and
        -not $item.Current.IsOffscreen) { $item }
  }
} 'dialog button'
$action = [System.Windows.Automation.InvokePattern]$control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
$action.Invoke()
