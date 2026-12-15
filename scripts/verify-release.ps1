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
    & $launcher -C $workspace addon create smoke full ts | Out-Null
    $built = & $launcher -C $workspace addon build smoke | Out-String | ConvertFrom-Json
    $checked = & $launcher -C $workspace addon validate smoke | Out-String | ConvertFrom-Json
    if ($checked.digest -ne $built.digest -or $checked.tools[0].name -ne 'smoke_greet') { throw 'SDK build or validation failed.' }
    $installed = & $launcher -C $workspace addon install smoke | Out-String | ConvertFrom-Json
    if ($installed.enabled -or $installed.digest -ne $built.digest) { throw 'Unexpected addon trust state.' }
    & $launcher -C $workspace addon trust local.smoke $built.digest | Out-Null
    $tools = & $launcher -C $workspace tools | Out-String | ConvertFrom-Json
    if ($tools.name -notcontains 'smoke_greet' -or $tools.name -notcontains 'askUserQuestion') { throw 'Addon registry failed.' }
    Write-Output "Verified $Target archives, offline installation and addon SDKs for ohmycli $version."
} finally {
    Pop-Location
    $resolved = (Resolve-Path -LiteralPath $scratch).Path
    if ($resolved -eq $scratch -and (Split-Path -Parent $resolved) -eq $output -and (Split-Path -Leaf $resolved) -match '^\.verify-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
