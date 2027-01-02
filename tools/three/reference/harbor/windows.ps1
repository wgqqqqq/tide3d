# Package this beside the Windows player. No network or account access.
param(
    [string]$Game = $PSScriptRoot,
    [string]$OutputDirectory = (Join-Path $PSScriptRoot 'results'),
    [switch]$Qdc,
    [string]$Executable = (Join-Path $Game 'tide-view.exe'),
    [ValidateSet("auto", "surface", "blit")][string]$Present = "auto"
)
$ErrorActionPreference = 'Stop'
if ($Qdc) { $OutputDirectory = 'C:\Temp\QDC_Logs' }
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$stdout = Join-Path $OutputDirectory 'window.txt'
$stderr = Join-Path $OutputDirectory 'adapter.txt'
$env:TIDE_VIEW_PRESENT = $Present
$env:TIDE_VIEW_SIZE = '640x400'
$env:TIDE_FRAME_LIMIT = '3'
$player = Start-Process -FilePath $Executable -WorkingDirectory $Game -ArgumentList '.\game.js' -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru -NoNewWindow
$null = $player.Handle
if (-not $player.WaitForExit(180000)) {
    $player.Kill()
    throw 'Player did not finish three frames within three minutes'
}
$player.WaitForExit()
$adapter = Get-Content -Raw $stderr
$summary = Get-Content -Raw $stdout
Write-Output $adapter
Write-Output $summary
if ($player.ExitCode -ne 0 -or -not $adapter -or $adapter -notmatch 'Tide3D / .+ / (Dx12|Vulkan)' -or
    -not $summary -or $summary -notmatch '640x400 / [1-9]\d* draws / [1-9]\d* instances') {
    throw "Window test failed with exit code $($player.ExitCode)"
}
$path = switch ($Present) {
    'surface' { 'wgpu-surface' }
    'blit' { 'win32-blit' }
    default { '(wgpu-surface|win32-blit)' }
}
if ($adapter -notmatch "Presentation: $path") { throw "Missing or unexpected presentation path" }
if ($Qdc) {
    Set-Content -Path 'C:\Temp\QDCTestDone.txt' -Value 'Window test passed'
}
