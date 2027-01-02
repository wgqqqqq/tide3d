# Offline regression for the same Windows PowerShell 5.1 used by go.cmd.
$ErrorActionPreference='Stop'
. "$PSScriptRoot/measure.ps1"
if ($env:OS -eq 'Windows_NT') {
    Add-Type -AssemblyName System.Drawing
    Add-Type -ReferencedAssemblies System.Drawing -Path "$PSScriptRoot/window.cs"
}
$errors=$null
$tokens=$null
$null=[System.Management.Automation.Language.Parser]::ParseFile("$PSScriptRoot/run.ps1",[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw $errors[0] }
function Assert-Rejected([scriptblock]$Action) {
    try { & $Action } catch { return }
    throw 'Bad input accepted'
}
$job=@{frames=240;at=@(70,180);kind='timed'}
$trace=New-TemporaryFile
try {
    $rows=@('Application,ProcessID,TimeInMs,MsUntilDisplayed')
    for($i=0;$i -lt 240;$i++) {
        $t=$i*20
        if ($i -ge 70) { $t+=120 }
        if ($i -ge 180) { $t+=80 }
        $rows+="tide-view.exe,77,$t,10"
    }
    $rows[5]='tide-view.exe,77,80,NA'
    $rows[62],$rows[90]=$rows[90],$rows[62]
    $rows | Set-Content -Encoding Ascii $trace.FullName
    $m=Measure-LabTrace $trace.FullName 77 $job
    if (($m.gaps -join ',') -ne '140,100' -or $m.known -ne 239) { throw 'Wrong display intervals' }
    Assert-Rejected { Measure-LabTrace $trace.FullName 78 $job }
    $rows[0..150] | Set-Content -Encoding Ascii $trace.FullName
    Assert-Rejected { Measure-LabTrace $trace.FullName 77 $job }
} finally { Remove-Item -LiteralPath $trace.FullName }
$text='ShaderPass / 1280x720 / 1 draws / 3 instances'
$log=@'
Tide3D / Qualcomm Adreno / Vulkan
Loaded .\game.js
Presentation: wgpu-surface
present_mode: Fifo
Resize probe frame 1: rendered 1280x720
Resize probe frame 70: maximize=true
Resize probe frame 71: rendered 1920x991
Resize probe frame 180: maximize=false
Resize probe frame 181: rendered 1280x720
'@
if ((Test-LabWindow $log $text $job) -ne '1920x991') { throw 'Missing extent' }
Assert-Rejected { Test-LabWindow ($log+'device lost') $text $job }
Assert-Rejected { Test-LabWindow ($log.Replace('frame 181','frame 182')) $text $job }
Assert-Rejected { Test-LabWindow ($log.Replace('wgpu-surface','win32-blit')) $text $job }
Write-Host 'Harbor window and display trace checks passed'
