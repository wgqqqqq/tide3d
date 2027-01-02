# Run inside an interactive QDC Windows ARM64 desktop, not in session 0.
[CmdletBinding()]
param([Parameter(Position=0)][ValidatePattern('^(quick|compare|race|full[345]?|manual[345]?)$')][string]$Mode='quick')
$ErrorActionPreference = 'Stop'
$Mode = $Mode.ToLowerInvariant()
$clock = [Diagnostics.Stopwatch]::StartNew()
$start = [DateTime]::UtcNow.ToString('o')
Set-Location $PSScriptRoot
. .\measure.ps1
$manifest = Get-Content -Raw .\manifest.json | ConvertFrom-Json
$jobs = @($manifest.plans.$Mode)
if ($manifest.version -notin 1,2 -or !$jobs.Count -or !$jobs[0].player) { throw 'Empty or invalid test plan' }
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
if (!$session -or ![Environment]::UserInteractive -or $env:PROCESSOR_ARCHITECTURE -ne 'ARM64') {
    throw 'Expected an interactive Windows ARM64 desktop'
}
foreach ($file in $manifest.files.PSObject.Properties) {
    if ((Get-FileHash -LiteralPath $file.Name -Algorithm SHA256).Hash -ne $file.Value) { throw "Hash mismatch: $($file.Name)" }
}
$tag = 'lab-' + [Guid]::NewGuid().ToString('N').Substring(0,8)
$root = Join-Path 'C:\Temp\QDC_Logs' $tag
$gpu = Get-CimInstance Win32_VideoController | Where-Object Name -Match 'Adreno' | Select-Object -First 1
if (!$gpu) { throw 'Missing Adreno GPU' }
New-Item -ItemType Directory -Path $root | Out-Null
Copy-Item .\manifest.json $root
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -Path .\window.cs
$desktop = New-Object LabDesktop
$report = [ordered]@{
    tag=$tag; mode=$Mode; start=$start; arch=$env:PROCESSOR_ARCHITECTURE; session=$session
    os=[Environment]::OSVersion.VersionString; gpu=$gpu.Name; driver=$gpu.DriverVersion
    original=$desktop.Original; results=@(); passed=$false
}
$env:TIDE_VIEW_PRESENT='surface'
$env:TIDE_VIEW_SIZE='1280x720'
$env:TIDE_GPU_PROGRESS='1'
$env:TIDE_INSTANCE_STREAM='auto'
$env:TIDE_GAME_SAMPLE='1'
$env:TIDE_ASSET_DIR=$PSScriptRoot
$env:WGPU_BACKEND='vulkan'

function Show-LabResults($Title) {
    Clear-Host
    Write-Host ("TIDE {0} {1} {2} {3:n1}s  DPI {4}" -f $Mode,$Title,$tag,$clock.Elapsed.TotalSeconds,$report.dpi) -ForegroundColor Cyan
    foreach ($item in $report.results) {
        if (!$item.passed) { Write-Host "$($item.name) ERROR $($item.error)" -ForegroundColor Red; continue }
        if ($item.job.kind -eq 'picture') {
            foreach ($s in $item.samples) {
                Write-Host "$($item.name) images=$($s.count) firstFill=$($s.filledMs)ms dark=$($s.black) white=$($s.white) late=$($s.late)"
            }
        } elseif ($item.job.kind -eq 'timed') {
            $ms = ($item.gaps | ForEach-Object { [Math]::Round($_) }) -join '/'
            Write-Host "$($item.name) MAX/REST ms=$ms display/s=$($item.displayRate) NA=$($item.rows-$item.known)"
        } else { Write-Host "$($item.name) inspect mouse and HUD manually" }
    }
}

function Invoke-LabJob($Job, $Meta, $Dir) {
    $trace = "$tag-$($Meta.name)"
    $env:TIDE_SAVE_DIR=Join-Path $Dir 'save'
    $env:TIDE_ADRENO_RESIZE=$Job.policy
    $env:TIDE_FRAME_LIMIT=$Job.frames
    $env:TIDE_VIEW_RESIZE_AT=if ($Job.at.Count) { $Job.at -join ',' } else { $null }
    $env:TIDE_VIEW_RECORD=$null
    $env:TIDE_VIEW_SURFACE_REPLAY=$null
    $entry='.\game.js'
    if ($Job.frames -eq 1600) {
        $entry='.\mission.js'
        $env:TIDE_VIEW_RECORD=$Dir
        $env:TIDE_VIEW_SURFACE_REPLAY='1'
    }
    $Meta.entry=$entry
    $pm=$null
    $player=$null
    $pictures=$null
    $period=1000
    try {
        if ($Job.kind -eq 'timed') {
            $flags="--process_name tide-view.exe --session_name $trace --terminate_on_proc_exit --timed 140 --terminate_after_timed --no_track_input --no_console_stats --output_file $Dir\present.csv"
            $pm=Start-Process .\PresentMon.exe -ArgumentList $flags -RedirectStandardOutput "$Dir\pm-out.txt" -RedirectStandardError "$Dir\pm-err.txt" -PassThru -NoNewWindow
            $null=$pm.Handle
            Start-Sleep -Milliseconds 1400
            if ($pm.HasExited) { throw 'PresentMon failed to start' }
        } elseif ($Job.kind -eq 'picture') {
            $pictures=New-Object LabCapture
            $period=12
        }
        $Meta.launch=[DateTime]::UtcNow.ToString('o')
        $player=Start-Process ".\$($Job.player)\tide-view.exe" -ArgumentList $entry -WorkingDirectory $PSScriptRoot -RedirectStandardOutput "$Dir\summary.txt" -RedirectStandardError "$Dir\adapter.txt" -PassThru -NoNewWindow
        $null=$player.Handle
        $Meta.pid=$player.Id
        $watch=[Diagnostics.Stopwatch]::StartNew()
        $peak=0L
        while (!$player.WaitForExit($period)) {
            if ($pictures) { $pictures.Sample($player.Id,$watch.ElapsedMilliseconds,$Dir) }
            if ($watch.Elapsed.TotalSeconds -gt 125) { throw 'Player timeout' }
            $player.Refresh()
            $peak=[Math]::Max($peak,$player.WorkingSet64)
        }
        $player.WaitForExit()
        $Meta.end=[DateTime]::UtcNow.ToString('o')
        $Meta.peakMiB=[Math]::Round($peak/1MB,2)
        $Meta.exitCode=$player.ExitCode
        if ($Meta.exitCode -ne 0) { throw "Player exit $($Meta.exitCode)" }
    } finally {
        if ($player -and !$player.HasExited) { $player.Kill(); $player.WaitForExit() }
        if ($pm -and !$pm.WaitForExit(2000)) {
            Invoke-LabStop .\PresentMon.exe "--session_name $trace --terminate_existing_session" $Dir
            if (!$pm.WaitForExit(5000)) { throw 'PresentMon failed to flush' }
        }
        if ($pm) { $pm.WaitForExit() }
    }
    $log=Get-Content -Raw "$Dir\adapter.txt"
    $text=Get-Content -Raw "$Dir\summary.txt"
    $extent=Test-LabWindow $log $text $Job
    if ($Job.policy) {
        if (!$log.Contains("Adreno resize policy: $($Job.policy)")) { throw 'Wrong resize policy' }
        $applied=[regex]::Matches($log,'Adreno maximize applied: (\d+x\d+) after ([\d.]+) ms')
        if ($Job.at.Count -and ($applied.Count -ne $Job.at.Count/2 -or
            @($applied | Where-Object { $_.Groups[1].Value -ne $extent }).Count)) { throw 'Unconfirmed native maximize' }
        $Meta.maximizeMs=@($applied | ForEach-Object { [double]$_.Groups[2].Value })
    }
    if ($extent) {
        if ($report.extent -and $report.extent -ne $extent) { throw 'Client extent changed across runs' }
        $report.extent=$extent
    }
    $Meta.reused=[regex]::Matches($log,'Reusing Adreno drawable:').Count
    $Meta.rebuilt=[regex]::Matches($log,'Replacing Adreno Vulkan surface:').Count
    if ($Job.frames -eq 1600) {
        $last=Get-Content -Raw "$Dir\step-1600.json" | ConvertFrom-Json
        if (!$last.surface -or $last.offscreenFrames -ne 0 -or !$last.state.done -or
            $last.state.violations -ne 0 -or $last.state.result -ne 'won' -or $last.state.agents -ne 10000) { throw 'Mission failed' }
        $Meta.rgba=(Get-FileHash "$Dir\step-1600.rgba").Hash
        if ($report.rgba -and $Meta.rgba -ne $report.rgba) { throw 'Final image mismatch' }
        $report.rgba=$Meta.rgba
    }
    if ($pictures) {
        $Meta.samples=$pictures.Samples.ToArray()
        if ($Meta.samples.Count -ne $Job.at.Count/2) { throw 'Missing capture phase' }
        foreach ($s in $Meta.samples) {
            if ($s.count -lt 2 -or $s.filledMs -lt 0 -or $s.white -or $s.late) { throw 'Inspect client captures' }
        }
    }
    if ($pm) {
        if ((Get-Content -Raw "$Dir\pm-err.txt") -match '\S') { throw 'PresentMon reported an error' }
        $metrics=Measure-LabTrace "$Dir\present.csv" $Meta.pid $Job
        foreach ($key in $metrics.Keys) { $Meta[$key]=$metrics[$key] }
    }
}

try {
    $desktop.Prepare()
    $report.desktop=$desktop.Current
    $report.dpi=$desktop.Dpi
    foreach ($job in $jobs) {
        if ($job.kind -eq 'picture' -and !$report.timedSeconds) {
            $report.timedSeconds=$clock.Elapsed.TotalSeconds
            $report | ConvertTo-Json -Depth 8 | Set-Content "$root\timing.json" -Encoding UTF8
            Show-LabResults 'TIMING'
            Start-Sleep -Seconds 2
        }
        $name='{0:D2}-{1}' -f ($report.results.Count+1),$job.player
        $dir=Join-Path $root $name
        New-Item -ItemType Directory -Path $dir | Out-Null
        $meta=[ordered]@{name=$name;job=$job;passed=$false;start=[DateTime]::UtcNow.ToString('o')}
        try {
            $meta.hash=$manifest.files.($job.player+'/tide-view.exe')
            if (!$meta.hash -or $manifest.players -notcontains $job.player) { throw 'Unknown player' }
            if ($desktop.Current -ne $report.desktop -or $desktop.Dpi -ne $report.dpi) { throw 'Desktop changed' }
            Write-Host "TIDE $name / $($job.kind) / $($job.frames) frames"
            Invoke-LabJob $job $meta $dir
            $meta.passed=$true
        } catch { $meta.error="Line $($_.InvocationInfo.ScriptLineNumber) $($_.Exception.Message)" }
        $meta | ConvertTo-Json -Depth 8 | Set-Content "$dir\result.json" -Encoding UTF8
        $report.results+=@($meta)
        Show-LabResults 'RUN'
    }
    if (!$report.timedSeconds) { $report.timedSeconds=$clock.Elapsed.TotalSeconds }
    $report.passed=($report.results.Count -eq $jobs.Count -and !($report.results | Where-Object { !$_.passed }))
} catch { $report.error=$_.Exception.Message }
finally {
    try { $desktop.Dispose() } catch { $report.error=$_.Exception.Message; $report.passed=$false }
}
$report.totalSeconds=$clock.Elapsed.TotalSeconds
$report | ConvertTo-Json -Depth 8 | Set-Content "$root\summary.json" -Encoding UTF8
Compress-Archive -Path $root -DestinationPath "$root.zip" -CompressionLevel Fastest
if (!$report.passed) { Show-LabResults 'FAIL'; Write-Host $report.error; exit 1 }
Show-LabResults 'DONE'
exit 0
