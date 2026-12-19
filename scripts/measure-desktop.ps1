param(
    [switch]$Json,
    [int]$Samples = 3,
    [double]$IntervalSeconds = 1.0,
    [int]$RootPid = 0
)

$ErrorActionPreference = 'Stop'
if ($Samples -lt 1) { $Samples = 1 }
if ($IntervalSeconds -lt 0.2) { $IntervalSeconds = 0.2 }

$logicalCpus = [Math]::Max(1, [Environment]::ProcessorCount)

function Get-ProcessTree([int]$preferredRootPid) {
    $all = @(Get-CimInstance Win32_Process)
    $roots = @()
    if ($preferredRootPid -gt 0) {
        $roots = @($preferredRootPid)
    } else {
        $roots = @($all | Where-Object { $_.Name -ieq 'melodown.exe' } | ForEach-Object { [int]$_.ProcessId })
    }
    if (-not $roots.Count) { return @() }

    $tree = New-Object 'System.Collections.Generic.HashSet[int]'
    foreach ($root in $roots) { [void]$tree.Add($root) }
    $changed = $true
    while ($changed) {
        $changed = $false
        foreach ($p in $all) {
            $pidValue = [int]$p.ProcessId
            if ($tree.Contains($pidValue)) { continue }
            if ($tree.Contains([int]$p.ParentProcessId)) {
                [void]$tree.Add($pidValue)
                $changed = $true
            }
        }
    }

    # WebView2 may re-parent helper processes, so include every process that
    # uses SoundTube's WebView2 user-data directory as well.
    $appData = Join-Path $env:LOCALAPPDATA 'app.melodown.desktop\EBWebView'
    foreach ($p in $all) {
        if ($p.Name -ieq 'msedgewebview2.exe' -and $p.CommandLine -and
            $p.CommandLine.IndexOf($appData, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            [void]$tree.Add([int]$p.ProcessId)
        }
    }

    $result = @()
    foreach ($id in $tree) {
        $meta = $all | Where-Object { [int]$_.ProcessId -eq $id } | Select-Object -First 1
        $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
        if (-not $proc) { continue }
        $role = $proc.ProcessName
        if ($proc.ProcessName -ieq 'msedgewebview2') {
            $cl = [string]$meta.CommandLine
            if ($cl -match '--type=renderer') { $role = 'webview-renderer' }
            elseif ($cl -match '--type=gpu-process') { $role = 'webview-gpu' }
            elseif ($cl -match '--utility-sub-type=network\.') { $role = 'webview-network' }
            elseif ($cl -match '--utility-sub-type=storage\.') { $role = 'webview-storage' }
            elseif ($cl -match '--type=crashpad-handler') { $role = 'webview-crashpad' }
            elseif ($cl -match '--embedded-browser-webview=1') { $role = 'webview-browser' }
            else { $role = 'webview-other' }
        }
        $result += [pscustomobject]@{
            pid   = $id
            name  = $proc.ProcessName
            role  = $role
            ws    = [double]$proc.WorkingSet64
            priv  = [double]$proc.PrivateMemorySize64
            cpu   = [double]$proc.TotalProcessorTime.TotalSeconds
            start = $proc.StartTime
        }
    }
    return $result
}

$initial = @(Get-ProcessTree $RootPid)
if (-not $initial.Count) {
    if ($Json) {
        [pscustomobject]@{
            running              = $false
            processes            = @()
            total_working_set_mb = 0
            total_private_mb     = 0
            total_private_ws_mb  = 0
            total_cpu_percent    = 0
        } | ConvertTo-Json -Depth 5
    } else {
        'SoundTube не запущен'
    }
    exit 0
}

$cpuById = @{}
foreach ($p in $initial) { $cpuById[$p.pid] = $p.cpu }

$elapsedTotal = 0.0
$cpuPercentById = @{}
for ($i = 0; $i -lt $Samples; $i++) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    Start-Sleep -Milliseconds ([int]($IntervalSeconds * 1000))
    $sw.Stop()
    $elapsedTotal += $sw.Elapsed.TotalSeconds
    $current = @(Get-ProcessTree $RootPid)
    foreach ($p in $current) {
        if ($cpuById.ContainsKey($p.pid)) {
            $delta = [Math]::Max(0.0, $p.cpu - $cpuById[$p.pid])
            $cpuById[$p.pid] = $p.cpu
            $pct = ($delta / [Math]::Max(0.001, $sw.Elapsed.TotalSeconds) / $logicalCpus) * 100.0
            if ($cpuPercentById.ContainsKey($p.pid)) {
                $cpuPercentById[$p.pid] += $pct
            } else {
                $cpuPercentById[$p.pid] = $pct
            }
        }
    }
}

$final = @(Get-ProcessTree $RootPid)
$perfPrivateWs = @{}
try {
    Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -ErrorAction Stop | ForEach-Object {
        $perfPid = [int]$_.IDProcess
        if ($perfPid -gt 0) { $perfPrivateWs[$perfPid] = [double]$_.WorkingSetPrivate }
    }
} catch {
    # Older Windows builds without the formatted counter fall back to $null.
}
$rows = @(
    foreach ($p in $final) {
        $pct = 0.0
        if ($cpuPercentById.ContainsKey($p.pid)) {
            $pct = $cpuPercentById[$p.pid] / $Samples
        }
        $privateWs = $null
        if ($perfPrivateWs.ContainsKey($p.pid)) {
            $privateWs = [math]::Round($perfPrivateWs[$p.pid] / 1MB, 1)
        }
        [pscustomobject]@{
            name            = $p.role
            process         = $p.name
            pid             = $p.pid
            ws_mb           = [math]::Round($p.ws / 1MB, 1)
            private_mb      = [math]::Round($p.priv / 1MB, 1)
            private_ws_mb   = $privateWs
            cpu_percent     = [math]::Round($pct, 2)
        }
    }
) | Sort-Object ws_mb -Descending

$totalWs = [math]::Round((($rows | Measure-Object ws_mb -Sum).Sum), 1)
$totalPrivate = [math]::Round((($rows | Measure-Object private_mb -Sum).Sum), 1)
$totalPrivateWs = [math]::Round((($rows | Measure-Object private_ws_mb -Sum).Sum), 2)
$totalCpu = [math]::Round((($rows | Measure-Object cpu_percent -Sum).Sum), 2)

if ($Json) {
    [pscustomobject]@{
        running              = $true
        samples              = $Samples
        interval_seconds     = $IntervalSeconds
        logical_cpus         = $logicalCpus
        processes            = @($rows)
        total_working_set_mb = $totalWs
        total_private_mb     = $totalPrivate
        total_private_ws_mb  = $totalPrivateWs
        total_cpu_percent    = $totalCpu
    } | ConvertTo-Json -Depth 5
} else {
    $rows | Format-Table name, pid, @{n = 'WS_MB'; e = { $_.ws_mb } },
        @{n = 'Private_MB'; e = { $_.private_mb } },
        @{n = 'PrivateWS_MB'; e = { $_.private_ws_mb } },
        @{n = 'CPU_%'; e = { $_.cpu_percent } } -AutoSize
    "Total: WS=$totalWs MB, Private=$totalPrivate MB, PrivateWS=$totalPrivateWs MB, CPU=$totalCpu%"
}
