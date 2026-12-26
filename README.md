# Codex 与 Antigravity 皮肤控制台

两款独立的桌面工具，提供 Windows x64 与 macOS 版。可以只安装其中一款。

## macOS

从 [Releases](https://github.com/HYX-2024-1020/Codex-Antigravity-Skin-Control/releases) 中最近一版包含 macOS ZIP 的发布下载对应 ZIP 和 `SHA256SUMS-macos.txt`。

macOS 版需要 macOS 13 或更新版本、Node.js 22 或更新版本和对应的桌面客户端。两个安装包均含 Apple 芯片与 Intel 原生程序，宿主客户端的系统要求另计。解压后将皮肤控制台拖到「应用程序」，打开一次完成后台服务的设置。

| 安装包 | 第一次打开 |
| --- | --- |
| `CodexSkin-mac-universal.zip` | 在控制台选择内置或本地壁纸，再点「应用壁纸」。如果 Codex 已在运行，先在 Codex 中按 ⌘Q，再从原来的图标打开。本地壁纸会复制到应用支持目录。 |
| `AntigravitySkin-mac-universal.zip` | 首次从控制台应用菜单选择「安装后台服务」，然后选取本地图片或视频并点击「应用壁纸」。如果 Antigravity 已在运行，先按 ⌘Q 退出，再从原来的图标打开。升级早期版本时也可在同一菜单刷新后台服务。 |

- 日常从原来的应用图标打开 Codex 或 Antigravity，后台服务会恢复上次启用的皮肤和设置。控制台平时可以用 ⌘Q 完全退出，红色关闭按钮和 ⌘W 则只收起窗口。
- 两套 macOS 控制台均可通过「导入预设」打开迁移包对应的 preset.json。保留 JSON 和相对路径中的壁纸文件，导入时控制台会把壁纸复制到本机并应用预设。两个控制台独立保存壁纸铺放、亮度、对比度、饱和度、暗色遮罩、壁纸模糊与局部玻璃设置。视频支持暂停和继续播放。点击「恢复原样」可撤下壁纸并关闭自动恢复。
- 仓库提供 [Codex 预设](macos/presets/codex/preset.json)和 [Antigravity 预设](macos/presets/antigravity/preset.json)。下载对应 JSON，把你自己的视频命名为 `wallpaper.mp4` 并放在 JSON 旁边，再点「导入预设」。
- Codex 支持用户消息气泡毛玻璃、面板强度与独立的毛玻璃补边。Antigravity 支持左右栏圆角、侧栏玻璃、边框权重和配色。Antigravity 导入的壁纸保存在 `~/.gemini/config/wallpaper-engine-control/imported-wallpapers`。素材库分组、Wallpaper Engine 场景录制与 Codex 启动过渡可在 Windows 版使用。
- 已启用皮肤时，后台服务会在宿主普通冷启动时通过本机调试接口重新启动一次宿主，窗口可能短暂闪一下。卸载前，在控制台恢复原样或关闭增强控制，然后在 `~/Library/LaunchAgents/` 停用并移除对应的 `com.hyxs.skin-control.codex-startup.plist` 或 `com.hyxs.skin-control.antigravity-startup.plist`。Codex 还使用 `com.hyxs.skin-control.codex-wallpaper.plist`。Antigravity 的后台插件位于 `~/.gemini/config/plugins/theme-control-center`。

在 Mac 上装好 Xcode 命令行工具后，从仓库根目录运行 `./macos/build.sh`。ZIP 和 SHA-256 校验文件在 `dist/macos/`。默认构建使用本地临时签名，适合本机运行。面向其他用户分发时可通过 `MACOS_CODESIGN_IDENTITY` 指定 Developer ID，并对分发包执行 Apple 公证。

## Windows 下载与安装

从 [Releases](https://github.com/HYX-2024-1020/Codex-Antigravity-Skin-Control/releases) 中最近一版包含 Windows ZIP 的发布下载对应 ZIP 和 `SHA256SUMS.txt`，**完整解压后双击 Install.cmd**。安装器会在桌面创建快捷方式。

| 下载 | 需要的环境 | 第一次打开 |
| --- | --- | --- |
| CodexSkin-win-x64.zip | Windows x64、Codex 桌面客户端；包内含 .NET 桌面运行时 | 打开 Codex，双击「Codex 皮肤控制台」，在壁纸库选择素材，点「应用壁纸」。关闭控制台后，皮肤在后台继续运行。 |
| AntigravitySkin-win-x64.zip | Windows x64、支持本地 sidecar 插件的 Antigravity 桌面客户端、PATH 中的 Node.js 22+ | 完全退出并重开 Antigravity，启用 Theme & Wallpaper Control Center。打开「Antigravity 皮肤控制台」，首次在「设置与连接」启用增强控制，再从壁纸库选择并应用壁纸。 |

使用 v1.4.2 起的 ZIP 升级时，先完全退出旧版控制台与皮肤后台。升级 Antigravity 版还需退出 Antigravity。运行 `Install.cmd`，按提示输入 `Y`，安装器会刷新桌面快捷方式、保留个人设置，并显示旧程序和插件的备份路径。使用 v1.4.1 或更早的 ZIP 重装时，请先备份并移开旧程序、插件和桌面快捷方式。

**Codex** 支持本地图片、视频、Wallpaper Engine 素材库、遮罩和对话气泡毛玻璃。在「设置与连接」可以暂停皮肤、恢复原样或管理壁纸库。场景实时播放需要安装 Wallpaper Engine。

**Antigravity** 的 Windows 完整包支持场景实时预览和应用，提供壁纸开关、亮度、对比度、饱和度、播放速度，以及玻璃透明度、雾化、边框、圆角和配色。首次安装需要选择自己的壁纸。

两个 Windows 完整包都读取 Steam 的各个库、默认作品和自制项目。选择场景或网页作品时，控制台调用本机 Wallpaper Engine 在独立窗口实时渲染，预览和应用均使用完整合成画面。独立窗口不转发鼠标交互，动画进度可能与桌面不同。要离线播放时，在 Codex 的壁纸管理中生成离线视频，或在 Antigravity 的作品卡片点击「生成动态视频」，后者通过本机 Wallpaper Engine 渲染 10 秒的 1080p 静音片段。

Windows 两个控制台共享静音偏好。在 `%LOCALAPPDATA%\ChatGptSkinStudio\settings.json` 中将 `MuteAllWallpapers` 设为 `true`，预览、应用或录制场景时会让 Wallpaper Engine 静音，包括桌面壁纸。默认关闭此选项。关闭后可在引擎中手动恢复声音。

对于 HEVC、AV1、WebM、MKV 等素材，可把支持 libx264 的 FFmpeg 加入 PATH，或放在 %LOCALAPPDATA%/ChatGptSkinStudio/tools/ffmpeg.exe。首次转换可能需要几分钟，兼容副本保存在 %LOCALAPPDATA%/ChatGptSkinStudio/compatible，视频最长边限制为 1920 像素。原文件保留在原目录。

### Antigravity 首次连接

如果控制台提示服务未就绪，先确认插件已加载。如果诊断提示无法连接宿主，完全退出 Antigravity，再从 PowerShell 运行下面的命令。自定义安装位置请替换程序路径。

    & "$env:LOCALAPPDATA\Programs\antigravity\Antigravity.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=39888

默认读取 Steam 默认安装位置下的 steamapps/workshop/content/431960。自定义 Steam 库可以设置用户环境变量后重启 Antigravity。例如：

    [Environment]::SetEnvironmentVariable('WALLPAPER_ENGINE_WORKSHOP', 'D:\SteamLibrary\steamapps\workshop\content\431960', 'User')

## Windows 构建

安装好 [Codex 构建依赖](codex/docs/BUILD.md)后，从仓库根目录用 PowerShell 7 执行：

```powershell
./codex/tools/build.ps1 -SkipInstaller
./distribution/package-win.ps1
```

两个 ZIP 和 `SHA256SUMS.txt` 写入 `dist/windows/`。仅构建不带 Windows 场景提取器的轻量版 Antigravity 可运行 `./distribution/package-win.ps1 -AntigravityOnly`，使用 Windows x64 自带的 .NET Framework 编译器，校验文件为 `SHA256SUMS-antigravity.txt`。PR 的 GitHub Actions 产物也包含两平台的 ZIP 和校验文件。

## 版本

从 v1.4.2 起，Codex Windows 程序、Antigravity 启动器与插件、macOS 应用均使用 [plugin.json](antigravity/plugin/plugin.json) 中的 `version`。GitHub Actions 在 tag 构建时校验版本，Windows ZIP 根目录包含 `VERSION.txt`。历史版本见[更新记录](CHANGELOG.md)。旧版 Windows v1.4.1 中，Codex 程序版本为 1.1.4，Antigravity 插件版本为 1.0.0。

## 源码与许可

- codex/ 基于 [PascalePaF/ChatGPT-Skin-Studio](https://github.com/PascalePaF/ChatGPT-Skin-Studio)（1.1.4，提交 af8c5b72b746ffb98062008b8502c382fa6a1a2e），包含本分支的管理器和原生渲染器源码。构建入口为 codex/tools/build.ps1，依赖见 codex/docs/BUILD.md。
- antigravity/plugin/ 基于 [Wandering233/antigravity-theme-control-center](https://github.com/Wandering233/antigravity-theme-control-center)，保留原作者 MIT 许可。antigravity/launcher/ 包含桌面启动器及图标。distribution/ 包含两款工具的安装脚本。
- 运行时和第三方许可随包分发。第三方桌宠单独安装。两款工具独立于宿主厂商；宿主升级后的兼容性需要重新验证。

卸载 Codex 版时先恢复原样，关闭登录时启动，再退出控制台。卸载 Antigravity 版时先关闭增强控制，再完全退出 Antigravity。随后移除对应桌面快捷方式和程序目录。程序位于 `%LOCALAPPDATA%/Programs` 下的 `ChatGptSkinStudio` 或 `AntigravitySkinPanel`，Antigravity 插件目录 `~/.gemini/config/plugins/theme-control-center` 也可移除。保留 `%LOCALAPPDATA%/ChatGptSkinStudio` 或 `~/.gemini/config/wallpaper-engine-control` 可在重装时继续使用原有设置。
