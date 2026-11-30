param(
    [string]$Programs = (Join-Path $env:LOCALAPPDATA 'Programs'),
    [string]$PluginHome = (Join-Path $env:USERPROFILE '.gemini\config\plugins'),
    [string]$Desktop = [Environment]::GetFolderPath('DesktopDirectory'),
    [switch]$Upgrade
)
$ErrorActionPreference = 'Stop'
$Programs = [IO.Path]::GetFullPath($Programs)
$PluginHome = [IO.Path]::GetFullPath($PluginHome)
$Desktop = [IO.Path]::GetFullPath($Desktop)
$app = Join-Path $PSScriptRoot 'app'
$pluginSource = Join-Path $PSScriptRoot 'plugin'
$codex = Test-Path -LiteralPath (Join-Path $app 'ChatGptSkinStudio.exe') -PathType Leaf
if ($codex) {
    $folder = 'ChatGptSkinStudio'
    $name = 'Codex 皮肤控制台'
    $legacyName = 'Codex皮肤控制台'
    $program = 'ChatGptSkinStudio.exe'
    $knownPrograms = @($program)
} elseif ((Test-Path -LiteralPath (Join-Path $app 'SkinPanel.exe') -PathType Leaf) -and
          (Test-Path -LiteralPath (Join-Path $pluginSource 'plugin.json') -PathType Leaf)) {
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if (!$node) { throw '请先安装 Node.js 22 或更高版本，并确认 PATH 包含 node.exe。' }
    $nodeVersion = & $node.Source --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) {
        throw '请先安装 Node.js 22 或更高版本。'
    }
    $folder = 'AntigravitySkinPanel'
    $name = 'Antigravity 皮肤控制台'
    $legacyName = '反重力皮肤控制台'
    $program = 'SkinPanel.exe'
    $knownPrograms = @($program, '反重力皮肤控制台.exe')
} else {
    throw '安装包不完整。请重新下载并完整解压 ZIP 后再运行 Install.cmd。'
}

$lock = [Threading.Mutex]::new($false, "Local\SkinControlInstaller-$folder")
$ownsLock = $false
try {
    try { $ownsLock = $lock.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $ownsLock = $true }
    if (!$ownsLock) { throw '已有同款安装器正在运行，请关闭它后再试。' }

    $target = Join-Path $Programs $folder
    $link = Join-Path $Desktop ($name + '.lnk')
    $legacyLink = Join-Path $Desktop ($legacyName + '.lnk')
    $id = [guid]::NewGuid().ToString('N')
    $backupName = "skin-control-backup-$id"
    $operations = @(
        @{ Source = $app; Destination = $target; Backup = (Join-Path (Join-Path $Programs $backupName) $folder); Directory = $true }
    )
    if (!$codex) {
        $plugin = Join-Path $PluginHome 'theme-control-center'
        $pluginBackup = Join-Path (Join-Path (Split-Path -Parent $PluginHome) $backupName) 'theme-control-center'
        $operations += @{ Source = $pluginSource; Destination = $plugin; Backup = $pluginBackup; Directory = $true }
    }
    $shell = New-Object -ComObject WScript.Shell
    $knownTargets = @($knownPrograms | ForEach-Object { Join-Path $target $_ })
    $operations += @{ Destination = $link; Backup = (Join-Path $Desktop ".$id-old.lnk") }
    if ((Test-Path -LiteralPath $legacyLink -PathType Leaf) -and
        $shell.CreateShortcut($legacyLink).TargetPath -in $knownTargets) {
        $operations += @{ Destination = $legacyLink; Backup = (Join-Path $Desktop ".$id-legacy.lnk"); RemoveOnly = $true }
    }

    $existing = @($operations | Where-Object { Test-Path -LiteralPath $_.Destination })
    if ((Test-Path -LiteralPath $target) -and
        !($knownTargets | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })) {
        throw "目录含有无法识别的安装，请先备份并移开：$target"
    }
    if (!$codex -and (Test-Path -LiteralPath $plugin)) {
        $manifest = Join-Path $plugin 'plugin.json'
        if (!(Test-Path -LiteralPath $manifest -PathType Leaf) -or
            (Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json).name -ne 'theme-control-center') {
            throw "目录含有无法识别的插件，请先备份并移开：$plugin"
        }
    }
    if ((Test-Path -LiteralPath $link) -and
        (!(Test-Path -LiteralPath $link -PathType Leaf) -or $shell.CreateShortcut($link).TargetPath -notin $knownTargets)) {
        throw "同名快捷方式指向其他程序，请先移开：$link"
    }
    if ($existing.Count -and !$Upgrade) {
        Write-Host '检测到已有安装。请先完全退出对应的皮肤控制台和后台。升级 Antigravity 版前也请完全退出 Antigravity。'
        Write-Host '确认后将更新程序和桌面快捷方式。旧程序和插件会自动备份，个人设置与壁纸会保留。'
        if ((Read-Host '输入 Y 继续，直接回车取消') -ne 'Y') { Write-Host '已取消安装。'; return }
    }

    try {
        foreach ($operation in $operations) {
            [IO.Directory]::CreateDirectory((Split-Path -Parent $operation.Destination)) | Out-Null
            if ($operation.RemoveOnly) { continue }
            if ($operation.Directory) {
                $operation.Stage = "$($operation.Destination).skin-stage-$id"
                Copy-Item -LiteralPath $operation.Source -Destination $operation.Stage -Recurse
            } else {
                $operation.Stage = Join-Path $Desktop ".$id-new.lnk"
                $exe = Join-Path $target $program
                $shortcut = $shell.CreateShortcut($operation.Stage)
                $shortcut.TargetPath = $exe
                $shortcut.WorkingDirectory = $target
                $shortcut.IconLocation = "$exe,0"
                $shortcut.Save()
            }
        }
        foreach ($operation in $operations) {
            if ($operation -in $existing) {
                [IO.Directory]::CreateDirectory((Split-Path -Parent $operation.Backup)) | Out-Null
                Move-Item -LiteralPath $operation.Destination -Destination $operation.Backup
                $operation.BackedUp = $true
            } elseif (Test-Path -LiteralPath $operation.Destination) {
                throw "安装目标刚被其他程序创建，请重试：$($operation.Destination)"
            }
            if ($operation.Stage) {
                # Same-volume rename. The destination must not already exist.
                if ($operation.Directory) { [IO.Directory]::Move($operation.Stage, $operation.Destination) }
                else { [IO.File]::Move($operation.Stage, $operation.Destination) }
                $operation.Installed = $true
            }
        }
    } catch {
        for ($i = $operations.Count - 1; $i -ge 0; $i--) {
            $operation = $operations[$i]
            try {
                if ($operation.Installed) {
                    Move-Item -LiteralPath $operation.Destination -Destination $operation.Stage
                }
                if ($operation.BackedUp) {
                    if ($operation.Directory) { [IO.Directory]::Move($operation.Backup, $operation.Destination) }
                    else { [IO.File]::Move($operation.Backup, $operation.Destination) }
                }
            } catch {
                Write-Warning "无法自动恢复 $($operation.Destination)，请检查备份 $($operation.Backup)：$_"
            }
        }
        throw
    } finally {
        foreach ($operation in $operations) {
            if ($operation.Stage -and (Test-Path -LiteralPath $operation.Stage)) {
                if ($operation.Directory) {
                    $stagePath = [IO.Path]::GetFullPath($operation.Stage)
                    if ($stagePath -eq "$($operation.Destination).skin-stage-$id") {
                        Remove-Item -LiteralPath $stagePath -Recurse -Force -ErrorAction Continue
                    }
                } else {
                    Remove-Item -LiteralPath $operation.Stage -Force -ErrorAction Continue
                }
            }
        }
    }
    foreach ($operation in $operations) {
        if (!$operation.BackedUp) { continue }
        if ($operation.Directory) { Write-Host "旧版备份：$($operation.Backup)" }
        else { Remove-Item -LiteralPath $operation.Backup -Force -ErrorAction Continue }
    }
    Write-Host "安装完成：$link"
} finally {
    if ($ownsLock) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
