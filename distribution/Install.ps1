param(
    [string]$Programs = (Join-Path $env:LOCALAPPDATA 'Programs'),
    [string]$PluginHome = (Join-Path $env:USERPROFILE '.gemini\config\plugins'),
    [string]$Desktop = [Environment]::GetFolderPath('DesktopDirectory')
)
$ErrorActionPreference = 'Stop'
if (Test-Path (Join-Path $PSScriptRoot 'app\ChatGptSkinStudio.exe')) {
    $folder = 'ChatGptSkinStudio'
    $name = 'Codex皮肤控制台'
    $program = 'ChatGptSkinStudio.exe'
    $copies = @(@{From='app'; To=(Join-Path $Programs $folder)})
} else {
    $node = Get-Command node.exe -ErrorAction Stop
    if (([version]((& $node.Source --version).TrimStart('v'))).Major -lt 22) {throw '请先安装 Node.js 22 或更高版本'}
    $folder = 'AntigravitySkinPanel'
    $name = '反重力皮肤控制台'
    $program = 'SkinPanel.exe'
    $copies = @(@{From='app'; To=(Join-Path $Programs $folder)},@{From='plugin'; To=(Join-Path $PluginHome 'theme-control-center')})
}
$link = Join-Path $Desktop ($name + '.lnk')
foreach ($copy in $copies) {
    if (Test-Path -LiteralPath $copy.To) {throw "请先备份并移开旧版本：$($copy.To)"}
    if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $copy.From) -PathType Container)) {throw "缺少文件夹：$($copy.From)"}
}
if (Test-Path -LiteralPath $link) {throw "快捷方式已存在：$link"}
foreach ($copy in $copies) {
    [IO.Directory]::CreateDirectory((Split-Path -Parent $copy.To)) | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $copy.From) -Destination $copy.To -Recurse
}
[IO.Directory]::CreateDirectory($Desktop) | Out-Null
$target = Join-Path $Programs $folder
$exe = Join-Path $target $program
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $target
$shortcut.IconLocation = "$exe,0"
$shortcut.Save()
Write-Host "安装完成：$link"
