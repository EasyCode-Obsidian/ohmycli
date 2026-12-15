$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows -or $PSVersionTable.PSVersion -lt [version]'7.4') {
    throw 'Build the Windows x64 release with PowerShell 7.4 or newer on Windows.'
}

function Get-CheckedDownload($Uri, $Path, $Sha256) {
    if (-not (Test-Path -LiteralPath $Path)) {
        Invoke-WebRequest -Uri $Uri -OutFile $Path -TimeoutSec 180
    }
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Sha256) {
        throw "SHA-256 mismatch: $Path"
    }
}

$root = Split-Path -Parent $PSScriptRoot
$output = [IO.Directory]::CreateDirectory((Join-Path $root 'release')).FullName
$stage = Join-Path $output ('.pack-' + [guid]::NewGuid().ToString('N'))
$app = [IO.Directory]::CreateDirectory((Join-Path $stage 'app')).FullName
$portable = [IO.Directory]::CreateDirectory((Join-Path $stage 'ohmycli')).FullName
$runtime = [IO.Directory]::CreateDirectory((Join-Path $portable 'runtime')).FullName
$node = 'node-v24.24.0-win-x64'
$archive = Join-Path $output "$node.zip"
$bundle = Join-Path $stage 'ohmycli.tgz'
$zip = Join-Path $stage 'ohmycli-windows-x64.zip'

Push-Location $root
try {
    $env:npm_config_allow_scripts = $null
    $version = (Get-Content -Raw package.json | ConvertFrom-Json).version
    npm run build -- --outDir (Join-Path $app 'dist')
    Copy-Item -LiteralPath package.json, package-lock.json, README.md, LICENSE, instruction-packs -Destination $app -Recurse
    Set-Location -LiteralPath $app
    npm ci --omit=dev --ignore-scripts --no-fund --no-audit
    if ((node "$app/dist/cli.js" --version) -ne $version) { throw 'CLI and package versions differ.' }
    npm pkg set bundleDependencies=true --json

    $raw = 'https://raw.githubusercontent.com'
    Get-CheckedDownload "$raw/standard-webhooks/standard-webhooks/daee8284cfe9d4e435ec16e3e68a8f30084d6aaf/libraries/LICENSE" `
        'node_modules/standardwebhooks/LICENSE' '5ec8c7b26b64d881a6706617bed25c049f97f2f35de034c756de8546fd6dbe27'
    Get-CheckedDownload "$raw/dqbd/tiktoken/4c8b748e07992c00386f3180af5c574b27b65139/LICENSE" `
        'node_modules/tiktoken/LICENSE' '418cb499b436128d653d79941333a5437b7be2ea9213dcc2f04d15d5d2c51d86'
    Get-CheckedDownload "$raw/facebook/yoga/042f5013152eb81c1552dec945b88f7b95ca350f/LICENSE" `
        'node_modules/yoga-layout/LICENSE' '52412d7bc7ce4157ea628bbaacb8829e0a9cb3c58f57f99176126bc8cf2bfc85'

    $filename = npm pack --silent --ignore-scripts --pack-destination $stage
    Copy-Item -LiteralPath (Join-Path $stage $filename) -Destination $bundle
    tar -xf $bundle -C $portable
    Get-CheckedDownload "https://nodejs.org/dist/v24.24.0/$node.zip" $archive `
        '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
    tar -xf $archive -C $runtime --strip-components 1 "$node/node.exe" "$node/LICENSE"
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'ohmycli.cmd') -Destination $portable
    if ((& "$portable/ohmycli.cmd" --version) -ne $version) { throw 'Portable CLI version check failed.' }
    [IO.Compression.ZipFile]::CreateFromDirectory($portable, $zip, 'Optimal', $true)

    $checksums = foreach ($file in $bundle, $zip) {
        Copy-Item -LiteralPath $file -Destination $output -Force
        $digest = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
        "$digest  $(Split-Path -Leaf $file)"
    }
    $checksums | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ascii
    $checksums
} finally {
    Pop-Location
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    if ($resolved -eq $stage -and (Split-Path -Parent $resolved) -eq $output -and (Split-Path -Leaf $resolved) -match '^\.pack-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
