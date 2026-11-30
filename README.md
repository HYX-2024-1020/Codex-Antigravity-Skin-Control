# Codex 与 Antigravity 皮肤控制台

两款独立的 Windows x64 桌面工具。可以只安装其中一款，直接使用自己电脑上的壁纸。

## 下载与安装

从 [下载页](https://github.com/HYX-2024-1020/Codex-Antigravity-Skin-Control/releases/latest) 下载对应 ZIP，**完整解压后双击 Install.cmd**。安装器会在桌面创建快捷方式。如果已有同名插件、程序或快捷方式，请先备份并移开旧版本。下载页附有 SHA256SUMS.txt。

| 下载 | 需要的环境 | 第一次打开 |
| --- | --- | --- |
| CodexSkin-win-x64.zip | Windows x64、Codex 桌面客户端；包内含 .NET 桌面运行时 | 打开 Codex，双击「Codex皮肤控制台」，在壁纸库选择素材，点「应用全局皮肤」。点 × 收进托盘，再次双击快捷方式可找回窗口。 |
| AntigravitySkin-win-x64.zip | Windows x64、支持本地 sidecar 插件的 Antigravity 桌面客户端、PATH 中的 Node.js 22+ | 完全退出并重开 Antigravity，启用 Theme & Wallpaper Control Center。打开「反重力皮肤控制台」，首次在「服务与诊断」启用增强控制，再从创意工坊选择壁纸。 |

**Codex** 支持本地图片、视频、Wallpaper Engine 素材库、遮罩和对话气泡毛玻璃。托盘菜单「退出并停止所有皮肤」可完全退出。部分场景需要提取或生成离线视频，支持情况取决于素材。

**Antigravity** 支持工坊视频和静态预览，提供壁纸开关、亮度、对比度、饱和度、播放速度，以及玻璃透明度、雾化、边框、圆角和配色。场景类作品使用作者提供的预览图。首次安装需要选择自己的壁纸。

### Antigravity 首次连接

如果控制台提示服务未就绪，先确认插件已加载。如果诊断提示无法连接宿主，完全退出 Antigravity，再从 PowerShell 运行下面的命令。自定义安装位置请替换程序路径。

    & "$env:LOCALAPPDATA\Programs\antigravity\Antigravity.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=39888

默认读取 Steam 默认安装位置下的 steamapps/workshop/content/431960。自定义 Steam 库可以设置用户环境变量后重启 Antigravity。例如：

    [Environment]::SetEnvironmentVariable('WALLPAPER_ENGINE_WORKSHOP', 'D:\SteamLibrary\steamapps\workshop\content\431960', 'User')

## 源码与许可

- codex/ 基于 [PascalePaF/ChatGPT-Skin-Studio](https://github.com/PascalePaF/ChatGPT-Skin-Studio)（1.1.4，提交 af8c5b72b746ffb98062008b8502c382fa6a1a2e），包含本分支的管理器和原生渲染器源码。构建入口为 codex/tools/build.ps1，依赖见 codex/docs/BUILD.md。
- antigravity/plugin/ 基于 [Wandering233/antigravity-theme-control-center](https://github.com/Wandering233/antigravity-theme-control-center)，保留原作者 MIT 许可。antigravity/launcher/ 包含桌面启动器及图标。distribution/ 包含两款工具的安装脚本。
- 运行时和第三方许可随包分发。第三方桌宠单独安装。两款工具独立于宿主厂商；宿主升级后的兼容性需要重新验证。

卸载时先从托盘退出管理器或完全退出 Antigravity，再移除对应桌面快捷方式和本次安装的目录。程序位于 %LOCALAPPDATA%/Programs 下的 ChatGptSkinStudio 或 AntigravitySkinPanel；反重力插件位于 ~/.gemini/config/plugins/theme-control-center。个人设置分别位于 %LOCALAPPDATA%/ChatGptSkinStudio 和 ~/.gemini/config/wallpaper-engine-control，可单独备份。
