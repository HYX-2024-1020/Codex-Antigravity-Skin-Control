param([string]$OutputDirectory = (Join-Path $PSScriptRoot '..\..\dist\launcher'))
$ErrorActionPreference = 'Stop'

$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The Windows x64 .NET Framework C# compiler was not found.'
}
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\plugin\plugin.json') -Raw | ConvertFrom-Json).version
$output = Join-Path ([IO.Directory]::CreateDirectory($OutputDirectory).FullName) 'SkinPanel.exe'
$attributes = [IO.Path]::GetTempFileName()
$attributesSource = "$attributes.cs"
Move-Item -LiteralPath $attributes -Destination $attributesSource
try {
    [IO.File]::WriteAllText($attributesSource, @"
using System.Reflection;
[assembly: AssemblyProduct("Antigravity Skin Control")]
[assembly: AssemblyVersion("$version.0")]
[assembly: AssemblyFileVersion("$version.0")]
"@)
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$output" `
        "/win32icon:$(Join-Path $PSScriptRoot 'SkinPanel-v2.ico')" `
        /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll `
        $attributesSource (Join-Path $PSScriptRoot 'SkinPanel.cs')
    if ($LASTEXITCODE -ne 0) { throw 'SkinPanel.exe compilation failed.' }
    $tray = Join-Path $OutputDirectory 'AntigravityTray.exe'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$tray" `
        "/win32icon:$(Join-Path $PSScriptRoot 'SkinPanel-v2.ico')" `
        /r:System.Windows.Forms.dll /r:System.Drawing.dll `
        $attributesSource (Join-Path $PSScriptRoot 'AntigravityTray.cs')
    if ($LASTEXITCODE -ne 0) { throw 'AntigravityTray.exe compilation failed.' }
} finally {
    Remove-Item -LiteralPath $attributesSource -Force
}
Write-Output $output
