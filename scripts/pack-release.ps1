param([switch]$NativeOnly, [string]$OutputDirectory = 'release')

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($PSVersionTable.PSVersion -lt [version]'7.4') {
    throw 'PowerShell 7.4 or newer is required.'
}

function Get-CheckedDownload($Uri, $Path, $Sha256) {
    if (Test-Path -LiteralPath $Path) {
        if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Sha256) { throw "SHA-256 mismatch: $Path" }
        return
    }
    $download = Join-Path $stage ([guid]::NewGuid().ToString('N'))
    Invoke-WebRequest -Uri $Uri -OutFile $download -TimeoutSec 180
    if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $Sha256) { throw "SHA-256 mismatch: $Uri" }
    Copy-Item -LiteralPath $download -Destination $Path
}

function Add-DependencyLicense($Package, $Uri, $Sha256) {
    $destination = Join-Path $app "node_modules/$Package/LICENSE"
    $cached = Join-Path $cache "$Package-LICENSE"
    if (Test-Path -LiteralPath $destination) {
        if ((Get-FileHash -LiteralPath $destination).Hash -ne $Sha256) { throw "Unexpected license: $Package" }
        return
    }
    Get-CheckedDownload $Uri $cached $Sha256
    Copy-Item -LiteralPath $cached -Destination $destination
}

function Write-UnixFile($Writer, $Source, $Name, $Mode) {
    $entry = [System.Formats.Tar.PaxTarEntry]::new('RegularFile', "ohmycli/$Name")
    $entry.Mode = [Convert]::ToInt32($Mode, 8)
    $entry.DataStream = [IO.File]::OpenRead($Source)
    try { $Writer.WriteEntry($entry) } finally { $entry.DataStream.Dispose() }
}

function New-UnixArchive($Destination, $Package, $NodeRoot) {
    $stream = [IO.Compression.GZipStream]::new([IO.File]::Create($Destination), [IO.Compression.CompressionLevel]::Optimal)
    $writer = [System.Formats.Tar.TarWriter]::new($stream)
    try {
        Write-UnixFile $writer "$PSScriptRoot/ohmycli.sh" 'ohmycli' '755'
        Write-UnixFile $writer "$NodeRoot/bin/node" 'runtime/node' '755'
        Write-UnixFile $writer "$NodeRoot/LICENSE" 'runtime/LICENSE' '644'
        foreach ($file in [IO.Directory]::EnumerateFiles($Package, '*', 'AllDirectories')) {
            $name = [IO.Path]::GetRelativePath($Package, $file).Replace('\', '/')
            $mode = if ($name -eq 'dist/cli.js') { '755' } else { '644' }
            Write-UnixFile $writer $file "package/$name" $mode
        }
    } finally { $writer.Dispose() }
}

function New-WindowsArchive($Destination, $Portable, $Archive, $NodeName) {
    $runtime = [IO.Directory]::CreateDirectory((Join-Path $Portable 'runtime')).FullName
    $source = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        foreach ($file in 'node.exe', 'LICENSE') {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($source.GetEntry("$NodeName/$file"), (Join-Path $runtime $file))
        }
    } finally { $source.Dispose() }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'ohmycli.cmd') -Destination $Portable
    [IO.Compression.ZipFile]::CreateFromDirectory($Portable, $Destination, 'Optimal', $true)
}

$nodeVersion = 'v24.24.0'
$hashes = [ordered]@{
    'win-x64' = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
    'darwin-arm64' = 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14'
    'darwin-x64' = '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272'
    'linux-arm64' = 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8'
    'linux-x64' = 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937'
}
$native = (node -p "process.platform + '-' + process.arch").Replace('win32-', 'win-')
if (!$hashes.Contains($native)) { throw "Unsupported build host: $native" }
$root = Split-Path -Parent $PSScriptRoot
$cache = [IO.Directory]::CreateDirectory((Join-Path $root 'release/runtime-cache')).FullName
$output = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory, $root)).FullName
$stage = Join-Path $output ('.pack-' + [guid]::NewGuid().ToString('N'))
$app = [IO.Directory]::CreateDirectory((Join-Path $stage 'app')).FullName
$portable = [IO.Directory]::CreateDirectory((Join-Path $stage 'ohmycli')).FullName
$bundle = Join-Path $stage 'ohmycli.tgz'

Push-Location $root
try {
    $env:npm_config_allow_scripts = $null
    $version = (Get-Content -Raw package.json | ConvertFrom-Json).version
    npm run build -- --outDir (Join-Path $app 'dist')
    Copy-Item -LiteralPath package.json, package-lock.json, README.md, README.en.md, CONTRIBUTING.md, LICENSE, instruction-packs, assets, packages, docs, examples -Destination $app -Recurse
    Set-Location -LiteralPath $app
    npm ci --workspaces=false --omit=dev --ignore-scripts --no-fund --no-audit
    if ((node "$app/dist/cli.js" --version) -ne $version) { throw 'CLI and package versions differ.' }
    npm pkg set bundleDependencies=true --json

    $raw = 'https://raw.githubusercontent.com'
    Add-DependencyLicense 'standardwebhooks' "$raw/standard-webhooks/standard-webhooks/daee8284cfe9d4e435ec16e3e68a8f30084d6aaf/libraries/LICENSE" `
        '5ec8c7b26b64d881a6706617bed25c049f97f2f35de034c756de8546fd6dbe27'
    Add-DependencyLicense 'tiktoken' "$raw/dqbd/tiktoken/4c8b748e07992c00386f3180af5c574b27b65139/LICENSE" `
        '418cb499b436128d653d79941333a5437b7be2ea9213dcc2f04d15d5d2c51d86'
    Add-DependencyLicense 'yoga-layout' "$raw/facebook/yoga/042f5013152eb81c1552dec945b88f7b95ca350f/LICENSE" `
        '52412d7bc7ce4157ea628bbaacb8829e0a9cb3c58f57f99176126bc8cf2bfc85'

    $filename = npm pack --silent --ignore-scripts --pack-destination $stage
    Copy-Item -LiteralPath (Join-Path $stage $filename) -Destination $bundle
    tar -xf $bundle -C $portable
    $package = Join-Path $portable 'package'
    foreach ($entry in 'sdk/dist/index.js', 'sdk/dist/worker.js', 'ui/dist/index.js', 'ui/dist/jsx-runtime.js') {
        if (!(Test-Path -LiteralPath (Join-Path $package "packages/$entry") -PathType Leaf)) {
            throw "Missing addon runtime in ohmycli.tgz: packages/$entry"
        }
    }
    if ([IO.Directory]::EnumerateFiles($package, '*.node', 'AllDirectories') | Select-Object -First 1) {
        throw 'Native dependencies require a separate package per target.'
    }
    $artifacts = @($bundle)
    foreach ($target in $hashes.Keys) {
        if ($NativeOnly -and $target -ne $native) { continue }
        $nodeName = "node-$nodeVersion-$target"
        $extension = if ($target -eq 'win-x64') { 'zip' } else { 'tar.gz' }
        $archive = Join-Path $cache "$nodeName.$extension"
        Get-CheckedDownload "https://nodejs.org/dist/$nodeVersion/$nodeName.$extension" $archive $hashes[$target]
        $label = $target -replace '^win-', 'windows-' -replace '^darwin-', 'macos-'
        $file = Join-Path $stage "ohmycli-$label.$extension"
        if ($target -eq 'win-x64') {
            New-WindowsArchive $file $portable $archive $nodeName
        } else {
            tar -xzf $archive -C $stage "$nodeName/bin/node" "$nodeName/LICENSE"
            New-UnixArchive $file $package (Join-Path $stage $nodeName)
        }
        if ($target -eq $native) {
            $smoke = [IO.Directory]::CreateDirectory((Join-Path $stage 'smoke test')).FullName
            if ($IsWindows) {
                [IO.Compression.ZipFile]::ExtractToDirectory($file, $smoke)
                $launcher = Join-Path $smoke 'ohmycli/ohmycli.cmd'
            } else {
                tar -xzf $file -C $smoke
                $launcher = Join-Path $smoke 'ohmycli/ohmycli'
            }
            if ((& $launcher --version) -ne $version) { throw 'Portable CLI version check failed.' }
            if ((& $launcher -C $smoke --lang en --help | Out-String) -notmatch 'ohmycli setup') { throw 'Portable CLI help check failed.' }
            & $launcher -C $smoke addon create portable full ts | Out-Null
            $built = & $launcher -C $smoke addon build portable | Out-String | ConvertFrom-Json
            if ($built.tools[0].name -ne 'portable_greet') { throw 'Portable addon build failed.' }
        }
        $artifacts += $file
    }

    $checksums = foreach ($file in $artifacts) {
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
