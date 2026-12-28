param([Parameter(Mandatory=$true)][int]$BrowserPid)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Disposable GitHub CI only' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class FixtureWindows {
  private delegate bool Callback(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Callback callback, IntPtr data);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int capacity);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
  public static IntPtr[] OwnedBy(uint expected) {
    var result=new List<IntPtr>();
    EnumWindows((hwnd, data) => {uint pid; GetWindowThreadProcessId(hwnd,out pid); if(pid==expected) result.Add(hwnd); return true;},IntPtr.Zero);
    return result.ToArray();
  }
  public static string Title(IntPtr hwnd) { var b=new StringBuilder(1024); GetWindowText(hwnd,b,b.Capacity); return b.ToString(); }
  public static string Class(IntPtr hwnd) { var b=new StringBuilder(256); GetClassName(hwnd,b,b.Capacity); return b.ToString(); }
}
'@
$descendants=[System.Windows.Automation.TreeScope]::Descendants
$nameProp=[System.Windows.Automation.AutomationElement]::NameProperty
$kindProp=[System.Windows.Automation.AutomationElement]::ControlTypeProperty
$buttonName= -join ([char[]](1057,1086,1079,1076,1072,1090,1100,32,1074,1080,1076,1077,1086))
$dialogTitle= -join ([char[]](1051,1086,1082,1072,1083,1100,1085,1099,1081,32,1088,1077,1085,1076,1077,1088,32,83,99,104,97,105))
$buttonCondition=[System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@([System.Windows.Automation.PropertyCondition]::new($nameProp,$buttonName),[System.Windows.Automation.PropertyCondition]::new($kindProp,[System.Windows.Automation.ControlType]::Button)))
$seen=@{}
for ($i=0;$i -lt 100;$i++) {
  foreach($hwnd in [FixtureWindows]::OwnedBy([uint32]$BrowserPid)) {
    $title=[FixtureWindows]::Title($hwnd)
    $class=[FixtureWindows]::Class($hwnd)
    $key="$hwnd $title $class"
    if(!$seen.ContainsKey($key)) { Write-Output ('FIXTURE_OWNED_WINDOW ' + $key); $seen[$key]=$true }
    if($title -cne $dialogTitle) { continue }
    $win=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    if($win.Current.ProcessId -ne $BrowserPid) { throw 'Unexpected process owner' }
    $target=$win.FindFirst($descendants,$buttonCondition)
    if ($null -ne $target) {
      $pattern=$target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      $pattern.Invoke(); Write-Output 'CI_NATIVE_CONSENT_INVOKED_FOR_EXACT_DIALOG_AND_PID'; exit 0
    }
  }
  Start-Sleep -Milliseconds 300
}
throw 'Exact native consent dialog or button not found in isolated test process'
