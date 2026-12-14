param(
  [Parameter(Mandatory = $true)][ValidateRange(1,2147483647)][int]$AppPid,
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Button,
  [string]$Selection
)
$ErrorActionPreference = 'Stop'
$stage = 'native-helper-setup'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class OmhNativeDialog
{
    private delegate bool WindowCallback(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, WindowCallback callback, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int capacity);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int capacity);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll", SetLastError=true)] private static extern bool PostMessage(IntPtr hwnd, uint message, UIntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, UIntPtr wParam, string lParam,
        uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern IntPtr ReadMessageTimeout(IntPtr hwnd, uint message, UIntPtr wParam, StringBuilder lParam,
        uint flags, uint timeout, out UIntPtr result);

    private static string Caption(IntPtr hwnd)
    {
        var value = new StringBuilder(512);
        GetWindowText(hwnd, value, value.Capacity);
        return value.ToString();
    }
    private static string ClassName(IntPtr hwnd)
    {
        var value = new StringBuilder(128);
        GetClassName(hwnd, value, value.Capacity);
        return value.ToString();
    }
    private static uint ProcessId(IntPtr hwnd)
    {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        return pid;
    }
    private static int Ownership(IntPtr hwnd, int appPid)
    {
        if (ProcessId(hwnd) == (uint)appPid) return 1;
        var current = GetWindow(hwnd, 4); // GW_OWNER: IFileDialog can be an owned shell popup.
        for (int depth = 0; depth < 32 && current != IntPtr.Zero; depth++, current = GetWindow(current, 4))
        {
            if (ProcessId(current) == (uint)appPid) return 2;
        }
        return 0;
    }
    public static string Diagnostics(int appPid, string expectedTitle)
    {
        int visible=0, exactVisible=0, exactHidden=0, exactPid=0, exactOwner=0, exactForeign=0,
            targetWindows=0, targetVisible=0, ownedDialog=0, ownedChrome=0, ownedShell=0,
            ownedOther=0, foreignDialog=0;
        EnumWindows((hwnd, unused) => {
            bool shown = IsWindowVisible(hwnd);
            bool exact = String.Equals(Caption(hwnd), expectedTitle, StringComparison.Ordinal);
            int ownership = Ownership(hwnd, appPid);
            if (ownership == 1) targetWindows++;
            if (!shown)
            {
                if (exact) exactHidden++;
                return true;
            }
            visible++;
            if (ownership == 1) targetVisible++;
            if (exact)
            {
                exactVisible++;
                if (ownership == 1) exactPid++;
                else if (ownership == 2) exactOwner++;
                else exactForeign++;
            }
            string kind = ClassName(hwnd);
            if (ownership == 0)
            {
                if (kind == "#32770") foreignDialog++;
            }
            else if (kind == "#32770") ownedDialog++;
            else if (kind.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal)) ownedChrome++;
            else if (kind == "CabinetWClass" || kind == "ExploreWClass" || kind == "ApplicationFrameWindow" ||
                     kind == "DirectUIHWND") ownedShell++;
            else ownedOther++;
            return true;
        }, IntPtr.Zero);
        return String.Format(System.Globalization.CultureInfo.InvariantCulture,
            "visible:{0},exactVisible:{1},exactHidden:{2},exactPid:{3},exactOwner:{4},exactForeign:{5}," +
            "targetWindows:{6},targetVisible:{7},ownedDialog:{8},ownedChrome:{9},ownedShell:{10},ownedOther:{11},foreignDialog:{12}",
            visible, exactVisible, exactHidden, exactPid, exactOwner, exactForeign, targetWindows, targetVisible,
            ownedDialog, ownedChrome, ownedShell, ownedOther, foreignDialog);
    }
    public static IntPtr[] FindDialogs(int appPid, string title)
    {
        var matches = new List<IntPtr>();
        EnumWindows((hwnd, unused) => {
            if (IsWindowVisible(hwnd) && String.Equals(Caption(hwnd), title, StringComparison.Ordinal) && Ownership(hwnd, appPid) != 0)
                matches.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return matches.ToArray();
    }
    public static IntPtr[] FindButtons(IntPtr dialog, string label)
    {
        var matches = new List<IntPtr>();
        EnumChildWindows(dialog, (hwnd, unused) => {
            if (!IsWindowVisible(hwnd) || !IsWindowEnabled(hwnd) || ClassName(hwnd) != "Button") return true;
            var text = new StringBuilder(512);
            UIntPtr result;
            if (ReadMessageTimeout(hwnd, 0x000D, new UIntPtr(512), text, 0x0002, 500, out result) != IntPtr.Zero &&
                String.Equals(text.ToString().Replace("&", ""), label, StringComparison.Ordinal))
                matches.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return matches.ToArray();
    }
    public static IntPtr[] FindFileNameEdits(IntPtr dialog)
    {
        var matches = new List<IntPtr>();
        EnumChildWindows(dialog, (hwnd, unused) => {
            int controlId = GetDlgCtrlID(hwnd);
            if ((controlId == 1001 || controlId == 1148) && IsWindowVisible(hwnd) && IsWindowEnabled(hwnd) && ClassName(hwnd) == "Edit")
                matches.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return matches.ToArray();
    }
    public static bool SetFileName(IntPtr field, string path)
    {
        UIntPtr result;
        return SendMessageTimeout(field, 0x000C, UIntPtr.Zero, path, 0x0002, 3000, out result) != IntPtr.Zero && result != UIntPtr.Zero;
    }
    public static bool ClosePicker(IntPtr dialog)
    {
        return PostMessage(dialog, 0x0010, UIntPtr.Zero, IntPtr.Zero);
    }
    public static bool Click(IntPtr dialog, IntPtr button)
    {
        // A hosted runner can reject a foreground request. BM_CLICK still
        // targets only the previously verified native dialog button.
        SetForegroundWindow(dialog);
        return PostMessage(button, 0x00F5, UIntPtr.Zero, IntPtr.Zero);
    }
}
'@

  function Wait-ForOne($query, [string]$description) {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
      $found = @(& $query)
      if ($found.Count -gt 1) { throw "Ambiguous native $description" }
      if ($found.Count -eq 1) { return $found[0] }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Native $description not found"
  }

  # Locate a visible HWND through Win32 rather than asking the desktop-wide
  # UIA provider to materialize every top-level element. Native shell dialogs
  # can be owned popups. Match either their PID or their root owner’s PID.
  $stage = 'native-find-owned-dialog'
  $dialog = Wait-ForOne { [OmhNativeDialog]::FindDialogs($AppPid, $Title) } 'dialog'
  if ($Title -cin @('Attach files','Open') -and $Button -ceq 'Cancel' -and -not $Selection) {
    $stage = 'native-close-file-picker'
    if (-not [OmhNativeDialog]::ClosePicker($dialog)) { throw 'Native picker did not accept close' }
    exit 0
  }
  if ($Selection) {
    $stage = 'native-fill-filename'
    $edit = @([OmhNativeDialog]::FindFileNameEdits($dialog))
    if ($edit.Count -gt 1) { throw 'Ambiguous native filename control' }
    if ($edit.Count -eq 1) {
      if (-not [OmhNativeDialog]::SetFileName($edit[0], $Selection)) { throw 'Native filename rejected' }
    } else {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($dialog)
      $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit
      )
      $field = Wait-ForOne {
        foreach ($item in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
          if ($item.Current.IsEnabled -and -not $item.Current.IsOffscreen -and
              ($item.Current.AutomationId -in @('1001','1148') -or $item.Current.Name -match '^File name:?$')) { $item }
        }
      } 'filename field'
      $value = [System.Windows.Automation.ValuePattern]$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $value.SetValue($Selection)
      if ($value.Current.Value -cne $Selection) { throw 'Native filename did not retain the path' }
    }
  }
  $stage = 'native-press-button'
  $buttons = @([OmhNativeDialog]::FindButtons($dialog, $Button))
  if ($buttons.Count -gt 1) { throw 'Ambiguous native dialog button' }
  if ($buttons.Count -eq 1) {
    if (-not [OmhNativeDialog]::Click($dialog, $buttons[0])) { throw 'Native button did not accept the click' }
  } else {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($dialog)
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button
    )
    $control = Wait-ForOne {
      foreach ($item in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
        if ($item.Current.Name.Replace('&','') -ceq $Button -and $item.Current.IsEnabled -and
            -not $item.Current.IsOffscreen) { $item }
      }
    } 'dialog button'
    $action = [System.Windows.Automation.InvokePattern]$control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $action.Invoke()
  }
} catch {
  # Only a fixed stage code is emitted. Never log the selected path, raw
  # accessibility tree, command line, or provider/document data.
  [Console]::Error.WriteLine('OMH_WINDOWS_NATIVE_PICKER=' + $stage)
  if ($stage -ne 'native-helper-setup') {
    try {
      [Console]::Error.WriteLine('OMH_WINDOWS_NATIVE_PICKER_COUNTS=' + [OmhNativeDialog]::Diagnostics($AppPid, $Title))
    } catch {}  # Preserve the original failure code if the diagnostics themselves are unavailable.
  }
  exit 1
}
