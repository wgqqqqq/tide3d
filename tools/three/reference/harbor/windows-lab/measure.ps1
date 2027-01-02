# The PresentMon 2.6.1 stop command writes a warning to stderr even on
# success. Windows PowerShell 5.1 turns 2>&1 into a terminating error with
# ErrorActionPreference=Stop. Keep this process separate from the recorder.
function Invoke-LabStop($Program, $Arguments, $Dir) {
    $stopper=Start-Process -FilePath $Program -ArgumentList $Arguments -PassThru -NoNewWindow -Wait `
        -RedirectStandardOutput "$Dir/pm-close.txt" -RedirectStandardError "$Dir/pm-close-err.txt"
    if ($stopper.ExitCode -ne 0) { throw "PresentMon stop failed ($($stopper.ExitCode))" }
}

# Keep the CSV row order independent of swapchain reuse. Display intervals
# are gaps between observed timestamps, not optical freezes or submit rates.
function Measure-LabTrace($Path, [int]$PlayerId, $Job) {
    $rows = @(Import-Csv -LiteralPath $Path | Sort-Object { [double]$_.TimeInMs })
    $missing = $Job.frames - $rows.Count
    if ($missing -lt 0 -or $missing -ge 0.08*$Job.frames) { throw "Incomplete trace ($missing rows missing)" }
    $times = New-Object 'System.Collections.Generic.List[double]'
    foreach ($row in $rows) {
        if ($row.Application -ne 'tide-view.exe' -or [int]$row.ProcessID -ne $PlayerId) { throw 'Wrong player' }
        if (!$row.TimeInMs -or !$row.MsUntilDisplayed -or !([double]$row.TimeInMs -ge 0)) { throw 'Invalid trace row' }
        if ($row.MsUntilDisplayed -eq 'NA') { $times.Add(-1); continue }
        $delay = [double]$row.MsUntilDisplayed
        $stamp = [double]$row.TimeInMs + $delay
        if ($delay -lt 0 -or [double]::IsInfinity($stamp) -or [double]::IsNaN($stamp)) { throw 'Bad timestamp' }
        $times.Add($stamp)
    }
    $known = @($times | Where-Object { $_ -ge 0 }).Count
    if ($known -lt 0.95*$rows.Count) { throw 'Too few display events' }
    $gaps = @()
    foreach ($action in $Job.at) {
        $low = $action - $missing - 14
        $high = $action + 13
        if ($low -lt 0 -or $high -ge $rows.Count) { throw 'Unbounded action' }
        $window = @($times[$low..$high] | Where-Object { $_ -ge 0 } | Sort-Object -Unique)
        if ($window.Count -lt 2) { throw 'Missing action interval' }
        $peak = 0.0
        for ($i=1; $i -lt $window.Count; $i++) { $peak=[Math]::Max($peak,$window[$i]-$window[$i-1]) }
        $gaps += [Math]::Round($peak,3)
    }
    $warm = @($times[60..($rows.Count-6)] | Where-Object { $_ -ge 0 } | Sort-Object -Unique)
    if ($warm.Count -lt 2) { throw 'No display timestamps' }
    $rate = [Math]::Round(1000*($warm.Count-1)/($warm[-1]-$warm[0]),2)
    return @{rows=$rows.Count; known=$known; gaps=$gaps; displayRate=$rate}
}

function Test-LabWindow($Log, $Text, $Job) {
    if ($Log -notmatch 'Tide3D / .*Adreno.* / Vulkan' -or $Log -notmatch 'Presentation: wgpu-surface' -or
        $Log -notmatch 'present_mode: Fifo' -or [regex]::Matches($Log,'Loaded \.').Count -ne 1 -or
        $Log -match 'panicked|win32-blit|device.{0,12}(lost|removed|reset|hung)|validation error|startup failed|MapRangeError|BufferAsyncError') {
        throw 'Native Vulkan failed'
    }
    if ($Text -notmatch '1280x720 / [1-9]\d* draws / [1-9]\d* instances') { throw 'Window not restored' }
    $actions = [regex]::Matches($Log,'Resize probe frame (\d+): maximize=(true|false)')
    $frames = [regex]::Matches($Log,'Resize probe frame (\d+): rendered (\d+x\d+)')
    if ($actions.Count -ne $Job.at.Count) { throw 'Missing or unexpected actions' }
    if (!$actions.Count) {
        if ($Job.kind -eq 'timed' -and $Log -match 'Window drawable:') { throw 'Fixed window resized' }
        return
    }
    if ($frames.Count -ne ($actions.Count+1) -or $frames[0].Groups[2].Value -ne '1280x720') { throw 'Missing rendered extent' }
    $large = $frames[1].Groups[2].Value
    if ($large -notmatch '^1920x(9[4-9]\d|10[0-2]\d)$') { throw "Unexpected maximum $large" }
    for ($i=0; $i -lt $actions.Count; $i++) {
        $zoom = ($i%2 -eq 0)
        $expected = if ($zoom) { $large } else { '1280x720' }
        if ([int]$actions[$i].Groups[1].Value -ne $Job.at[$i] -or $actions[$i].Groups[2].Value -ne "$zoom" -or
            [int]$frames[$i+1].Groups[1].Value -ne ($Job.at[$i]+1) -or $frames[$i+1].Groups[2].Value -ne $expected) {
            throw "Unexpected switch at action $i"
        }
    }
    return $large
}
