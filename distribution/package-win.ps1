[CmdletBinding()]
param(
    [string]$PublishDirectory,
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\dist\windows'),
    [switch]$AntigravityOnly
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$plugin = Join-Path $root 'antigravity\plugin'
$version = (Get-Content -LiteralPath (Join-Path $plugin 'plugin.json') -Raw | ConvertFrom-Json).version
$output = [IO.Path]::GetFullPath($OutputDirectory)
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = [IO.Path]::GetFullPath((Join-Path $tempRoot ('skin-package-' + [guid]::NewGuid().ToString('N'))))
if ([IO.Path]::GetDirectoryName($stage) -ne $tempRoot.TrimEnd('\')) { throw 'Invalid staging path.' }
$utf8 = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.IO.Compression.FileSystem

if (!$AntigravityOnly) {
    if (!$PublishDirectory) { $PublishDirectory = Join-Path $root 'codex\build\publish\win-x64' }
    $PublishDirectory = [IO.Path]::GetFullPath($PublishDirectory)
    foreach ($file in @('ChatGptSkinStudio.exe', 'ChatGptSkinStudio.dll', 'coreclr.dll', 'native\SkinRenderer.exe',
        'licenses\dotnet\LICENSE.txt', 'licenses\dotnet\THIRD-PARTY-NOTICES.txt', 'licenses\windowsdesktop\LICENSE.txt',
        'README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD-PARTY-NOTICES.txt', '使用说明.txt',
        'docs\BUILD.md', 'docs\KNOWN_ISSUES.md', 'docs\RESEARCH.md')) {
        if (!(Test-Path -LiteralPath (Join-Path $PublishDirectory $file) -PathType Leaf)) {
            throw "Incomplete Codex publish directory. Run codex/tools/build.ps1 -SkipInstaller first. Missing: $file"
        }
    }
    $codexVersion = [Reflection.AssemblyName]::GetAssemblyName((Join-Path $PublishDirectory 'ChatGptSkinStudio.dll')).Version
    if ($codexVersion.ToString(3) -ne $version) {
        throw "Codex publish version $codexVersion does not match $version. Rebuild Codex before packaging."
    }
}

function New-SkinArchive([string]$bundle, [string]$zipName) {
    foreach ($file in @('Install.ps1', 'Install.cmd')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $bundle
    }
    Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination $bundle
    [IO.File]::WriteAllText((Join-Path $bundle 'VERSION.txt'), "$version`n", $utf8)
    [IO.Compression.ZipFile]::CreateFromDirectory($bundle, (Join-Path $stage $zipName),
        [IO.Compression.CompressionLevel]::Optimal, $false, [Text.Encoding]::UTF8)
}

[IO.Directory]::CreateDirectory($stage) | Out-Null
try {
    $antigravity = Join-Path $stage 'antigravity'
    $null = & (Join-Path $root 'antigravity\launcher\build.ps1') -OutputDirectory (Join-Path $antigravity 'app')
    Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $antigravity 'app')
    Copy-Item -LiteralPath $plugin -Destination (Join-Path $antigravity 'plugin') -Recurse
    Move-Item -LiteralPath (Join-Path $antigravity 'app\AntigravityTray.exe') `
        -Destination (Join-Path $antigravity 'plugin\sidecars\control\AntigravityTray.exe') -Force
    if (!$AntigravityOnly) {
        # Ship the same offline reader and native recorder so either ZIP works independently.
        Copy-Item -LiteralPath $PublishDirectory -Destination (Join-Path $antigravity 'plugin\media-win') -Recurse
    }
    New-SkinArchive $antigravity 'AntigravitySkin-win-x64.zip'
    $archives = @('AntigravitySkin-win-x64.zip')

    if (!$AntigravityOnly) {
        $codex = Join-Path $stage 'codex'
        [IO.Directory]::CreateDirectory($codex) | Out-Null
        Copy-Item -LiteralPath $PublishDirectory -Destination (Join-Path $codex 'app') -Recurse
        New-SkinArchive $codex 'CodexSkin-win-x64.zip'
        $archives += 'CodexSkin-win-x64.zip'
    }
    $checksum = if ($AntigravityOnly) { 'SHA256SUMS-antigravity.txt' } else { 'SHA256SUMS.txt' }
    $hashes = foreach ($archive in $archives) {
        $hash = Get-FileHash -LiteralPath (Join-Path $stage $archive) -Algorithm SHA256
        $hash.Hash.ToLowerInvariant() + '  ' + $archive
    }
    [IO.File]::WriteAllLines((Join-Path $stage $checksum), [string[]]$hashes, $utf8)
    [IO.Directory]::CreateDirectory($output) | Out-Null
    foreach ($file in ($archives + $checksum)) {
        $destination = Join-Path $output $file
        Move-Item -LiteralPath (Join-Path $stage $file) -Destination $destination -Force
        Write-Output $destination
    }
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
