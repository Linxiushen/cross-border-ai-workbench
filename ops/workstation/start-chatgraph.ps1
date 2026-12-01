[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourcePath,
  [ValidateRange(1024, 65535)][int]$Port = 4317
)

$ErrorActionPreference = 'Stop'
$sourceDirectory = (Resolve-Path -LiteralPath $SourcePath).Path
$serverPath = Join-Path $sourceDirectory 'chatgraph\server.mjs'
if (-not (Test-Path -LiteralPath $serverPath -PathType Leaf)) { throw 'SourcePath must point to the ChatGraph repository root.' }
$lock = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'sources.lock.json') -Raw | ConvertFrom-Json
$expected = ($lock.sources | Where-Object { $_.id -eq 'chatgraph' }).revision
$actual = (& git -C $sourceDirectory rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $actual -ne $expected) { throw "ChatGraph revision differs from the reviewed source lock. Expected $expected." }
& git -C $sourceDirectory diff --quiet HEAD --
if ($LASTEXITCODE -ne 0) { throw 'ChatGraph has tracked modifications. Review them separately before running a modified service.' }
if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) { throw "Port $Port is occupied. No existing process was changed." }

$runtimeDirectory = Join-Path $sourceDirectory '.workstation-runtime'
New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stdout = Join-Path $runtimeDirectory "chatgraph-$Port-$stamp.stdout.log"
$stderr = Join-Path $runtimeDirectory "chatgraph-$Port-$stamp.stderr.log"
$nodePath = (Get-Command node -ErrorAction Stop).Source
$previousPort = $env:CHATGRAPH_PORT
$previousHost = $env:CHATGRAPH_HOST
try {
  $env:CHATGRAPH_PORT = [string]$Port
  $env:CHATGRAPH_HOST = '127.0.0.1'
  $process = Start-Process -FilePath $nodePath -ArgumentList 'chatgraph/server.mjs' -WorkingDirectory $sourceDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
} finally {
  if ($null -eq $previousPort) { Remove-Item Env:CHATGRAPH_PORT -ErrorAction SilentlyContinue } else { $env:CHATGRAPH_PORT = $previousPort }
  if ($null -eq $previousHost) { Remove-Item Env:CHATGRAPH_HOST -ErrorAction SilentlyContinue } else { $env:CHATGRAPH_HOST = $previousHost }
}

[PSCustomObject]@{
  ProcessId = $process.Id
  Url = "http://127.0.0.1:$Port"
  HealthUrl = "http://127.0.0.1:$Port/api/health"
  Stdout = $stdout
  Stderr = $stderr
  ApiConfiguration = "CHATGRAPH_BASE_URL=http://127.0.0.1:$Port"
}
