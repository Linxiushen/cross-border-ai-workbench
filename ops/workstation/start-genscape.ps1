[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourcePath,
  [ValidateRange(1, 3600)][int]$StartupTimeoutSeconds = 240
)

$ErrorActionPreference = 'Stop'
$sourceDirectory = (Resolve-Path -LiteralPath $SourcePath).Path
$webDirectory = Join-Path $sourceDirectory 'web'
$runner = Join-Path $webDirectory 'scripts\run-app.mjs'
$environmentFile = Join-Path $webDirectory '.env.local'
if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'SourcePath must point to the GenScape repository root.' }
if (-not (Test-Path -LiteralPath $environmentFile -PathType Leaf)) { throw 'Run node scripts/setup-local.mjs --port 3033 in the GenScape repository first.' }
if (-not (Test-Path -LiteralPath (Join-Path $webDirectory 'node_modules\next\dist\bin\next') -PathType Leaf)) { throw 'Install GenScape web dependencies before starting.' }
$portLine = Get-Content -LiteralPath $environmentFile -Encoding UTF8 | Where-Object { $_ -match '^PORT=\d+$' } | Select-Object -Last 1
if (-not $portLine) { throw 'GenScape web/.env.local must declare PORT.' }
$port = [int]($portLine -replace '^PORT=', '')
if ($port -lt 1024 -or $port -gt 65535) { throw 'Use an unprivileged local port from 1024 to 65535.' }
if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Port $port is occupied. No existing process was changed." }
$runtimeDirectory = Join-Path $sourceDirectory '.workstation-runtime'
New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$stdout = Join-Path $runtimeDirectory "genscape-$port-$stamp.stdout.log"
$stderr = Join-Path $runtimeDirectory "genscape-$port-$stamp.stderr.log"
$nodePath = (Get-Command node -ErrorAction Stop).Source
$process = Start-Process -FilePath $nodePath -ArgumentList '--env-file-if-exists=.env.local', 'scripts/run-app.mjs', 'dev' -WorkingDirectory $webDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
$healthUrl = "http://localhost:$port/api/health/live"
$status = 'starting'
$clock = [Diagnostics.Stopwatch]::StartNew()
Add-Type -AssemblyName System.Net.Http
$handler = [System.Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$handler.UseProxy = $false
$client = [System.Net.Http.HttpClient]::new($handler)
$client.MaxResponseContentBufferSize = 16384
try {
  while (-not $process.HasExited) {
    $remaining = $StartupTimeoutSeconds * 1000 - $clock.ElapsedMilliseconds
    if ($remaining -le 0) { break }
    $attempt = [Threading.CancellationTokenSource]::new([int][Math]::Min(3000, $remaining))
    $response = $null
    try {
      $response = $client.GetAsync($healthUrl, $attempt.Token).GetAwaiter().GetResult()
      if ($response.IsSuccessStatusCode -and $response.Content.Headers.ContentType.MediaType -eq 'application/json') {
        $health = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        if (($health.code -is [int] -or $health.code -is [long]) -and $health.code -eq 0 -and $health.data.status -ceq 'live') {
          $status = 'live'
          break
        }
      }
    } catch {
      # A listening socket, a compile-time response, or a timed-out probe can precede liveness.
    } finally {
      if ($null -ne $response) { $response.Dispose() }
      $attempt.Dispose()
    }
    $pause = [Math]::Min(1000, $StartupTimeoutSeconds * 1000 - $clock.ElapsedMilliseconds)
    if ($pause -gt 0) { [void]$process.WaitForExit([int]$pause) }
  }
} finally {
  $client.Dispose()
}
if ($process.HasExited) {
  throw "GenScape launcher exited before startup completed. Logs: $stdout and $stderr"
}
if ($status -eq 'starting') {
  Write-Warning "GenScape is still starting after $StartupTimeoutSeconds seconds. Process $($process.Id) is running. Check $stderr and $stdout."
}
[PSCustomObject]@{
  Status = $status
  ProcessId = $process.Id
  Url = if ($status -eq 'live') { "http://localhost:$port/canvas" } else { $null }
  HealthUrl = $healthUrl
  Stdout = $stdout
  Stderr = $stderr
}
