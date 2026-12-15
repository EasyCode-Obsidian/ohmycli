param(
    [Parameter(Mandatory)][ValidateSet('windows-x64', 'macos-x64', 'macos-arm64', 'linux-x64', 'linux-arm64')]
    [string]$Target,
    [string]$OutputDirectory = 'release'
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path -Parent $PSScriptRoot
$output = [IO.Path]::GetFullPath($OutputDirectory, $root)
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$native = (node -p "process.platform + '-' + process.arch") -replace '^win32-', 'windows-' -replace '^darwin-', 'macos-'
if ($Target -ne $native) { throw "Expected $Target but running on $native" }
$extension = if ($IsWindows) { 'zip' } else { 'tar.gz' }
$entries = Get-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt')
foreach ($name in 'ohmycli.tgz', "ohmycli-$Target.$extension") {
    $hash = (Get-FileHash -LiteralPath (Join-Path $output $name) -Algorithm SHA256).Hash
    if ($entries -notcontains "$hash  $name") { throw "Missing or invalid checksum: $name" }
}

$scratch = [IO.Directory]::CreateDirectory((Join-Path $output ('.verify-' + [guid]::NewGuid().ToString('N')))).FullName
Push-Location -LiteralPath $scratch
try {
    $prefix = Join-Path $scratch 'offline install'
    $bundle = Join-Path $output 'ohmycli.tgz'
    npm install --global --prefix $prefix --cache "$scratch/empty-cache" --offline --ignore-scripts --no-audit --no-fund $bundle
    $launcher = if ($IsWindows) { Join-Path $prefix 'ohmycli.cmd' } else { Join-Path $prefix 'bin/ohmycli' }
    if ((& $launcher --version) -ne $version) { throw 'Offline package version check failed.' }
    $workspace = [IO.Directory]::CreateDirectory((Join-Path $scratch 'workspace with spaces')).FullName
    $env:OHMYCLI_HOME = Join-Path $scratch 'test-home'
    if ((& $launcher -C $workspace --lang en --help | Out-String) -notmatch 'ohmycli setup') { throw 'Offline CLI help check failed.' }
    Write-Output "Verified $Target archives and offline installation of ohmycli $version."
} finally {
    Pop-Location
    $resolved = (Resolve-Path -LiteralPath $scratch).Path
    if ($resolved -eq $scratch -and (Split-Path -Parent $resolved) -eq $output -and (Split-Path -Leaf $resolved) -match '^\.verify-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
