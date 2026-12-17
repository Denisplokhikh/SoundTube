param([switch]$Json)

$ErrorActionPreference = 'Stop'
$all = @(Get-CimInstance Win32_Process)
$roots = @($all | Where-Object { $_.Name -ieq 'melodown.exe' } | ForEach-Object { [uint32]$_.ProcessId })
if (-not $roots.Count) {
    if ($Json) {
        [pscustomobject]@{ processes = @(); total_working_set_mb = 0; total_private_mb = 0 } | ConvertTo-Json -Depth 4
    } else {
        'SoundTube не запущен'
    }
    exit 0
}

$tree = New-Object 'System.Collections.Generic.HashSet[uint32]'
foreach ($root in $roots) { [void]$tree.Add($root) }
$changed = $true
while ($changed) {
    $changed = $false
    foreach ($p in $all) {
        $pidValue = [uint32]$p.ProcessId
        if ($tree.Contains($pidValue)) { continue }
        if ($tree.Contains([uint32]$p.ParentProcessId)) {
            [void]$tree.Add($pidValue)
            $changed = $true
        }
    }
}

$rows = @(
    foreach ($id in $tree) {
        $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
        if (-not $proc) { continue }
        [pscustomobject]@{
            name       = $proc.ProcessName
            pid        = $proc.Id
            ws_mb      = [math]::Round($proc.WorkingSet64 / 1MB, 1)
            private_mb = [math]::Round($proc.PrivateMemorySize64 / 1MB, 1)
        }
    }
) | Sort-Object ws_mb -Descending

$totalWs = [math]::Round((($rows | Measure-Object ws_mb -Sum).Sum), 1)
$totalPrivate = [math]::Round((($rows | Measure-Object private_mb -Sum).Sum), 1)

if ($Json) {
    [pscustomobject]@{
        processes            = @($rows)
        total_working_set_mb = $totalWs
        total_private_mb     = $totalPrivate
    } | ConvertTo-Json -Depth 4
} else {
    $rows | Format-Table name, pid, @{n = 'WS_MB'; e = { $_.ws_mb } }, @{n = 'Private_MB'; e = { $_.private_mb } } -AutoSize
    "Total: WS=$totalWs MB, Private=$totalPrivate MB"
}
