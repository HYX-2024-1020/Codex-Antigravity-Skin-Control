# 参与开发

使用 [Issues](https://github.com/HYX-2024-1020/Codex-Antigravity-Skin-Control/issues/new/choose) 报告问题。请提供系统、控制台及宿主客户端版本，并附复现步骤。

Windows 与 macOS 的构建入口见 [README](README.md)。修改后，先使用受影响的入口做冒烟验证，再按影响范围运行相关测试。Windows Codex 的测试入口见[构建说明](codex/docs/BUILD.md)。

提交 PR 时请说明改动和验证结果。PR 触发 GitHub Actions 构建两平台的 ZIP 和 SHA-256 校验文件，可从运行详情的 Artifacts 区域下载。
