param([Parameter(Mandatory=$true)][int]$BrowserPid)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Disposable GitHub CI only' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root=[System.Windows.Automation.AutomationElement]::RootElement
$children=[System.Windows.Automation.TreeScope]::Children
$descendants=[System.Windows.Automation.TreeScope]::Descendants
$idProp=[System.Windows.Automation.AutomationElement]::ProcessIdProperty
$nameProp=[System.Windows.Automation.AutomationElement]::NameProperty
$kindProp=[System.Windows.Automation.AutomationElement]::ControlTypeProperty
$pidCondition=[System.Windows.Automation.PropertyCondition]::new($idProp,$BrowserPid)
$buttonName= -join ([char[]](1057,1086,1079,1076,1072,1090,1100,32,1074,1080,1076,1077,1086))
$buttonCondition=[System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@([System.Windows.Automation.PropertyCondition]::new($nameProp,$buttonName),[System.Windows.Automation.PropertyCondition]::new($kindProp,[System.Windows.Automation.ControlType]::Button)))
for ($i=0;$i -lt 100;$i++) {
  $windows=$root.FindAll($children,$pidCondition)
  foreach($win in $windows){
    $target=$win.FindFirst($descendants,$buttonCondition)
    if ($null -ne $target) {
      $pattern=$target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      $pattern.Invoke(); Write-Output 'CI_NATIVE_CONSENT_INVOKED_FOR_FIXTURE_PID'; exit 0
    }
  }
  Start-Sleep -Milliseconds 300
}
foreach($win in $root.FindAll($children,$pidCondition)){
  Write-Output ('FIXTURE_WINDOW ' + $win.Current.Name + ' ' + $win.Current.ClassName)
  foreach($btn in $win.FindAll($descendants,[System.Windows.Automation.PropertyCondition]::new($kindProp,[System.Windows.Automation.ControlType]::Button))){
    Write-Output ('FIXTURE_BUTTON ' + $btn.Current.Name)
  }
}
throw 'Native consent button not found in isolated test process'
