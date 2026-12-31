# AirCursor

[![CI](https://github.com/leeclouddragon/air-cursor/actions/workflows/ci.yml/badge.svg)](https://github.com/leeclouddragon/air-cursor/actions/workflows/ci.yml)
[![Security](https://github.com/leeclouddragon/air-cursor/actions/workflows/security.yml/badge.svg)](https://github.com/leeclouddragon/air-cursor/actions/workflows/security.yml)
[![Release](https://img.shields.io/github/v/release/leeclouddragon/air-cursor?display_name=tag)](https://github.com/leeclouddragon/air-cursor/releases)
[![JS Budget](https://img.shields.io/badge/JS_Budget-%3C_220_KB-2ea44f)](./.github/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

> **专为 MacBook Air 打造的极轻本地多 Agent 控制台（比传统重型桌面端省 90%+ 内存）**
>
> *Independent open-source project, not affiliated with Grok Build or Anysphere.*

## 为什么要做 AirCursor？

当用户不再手写代码、只负责提需求和验收结果时，重型 Electron / IDE 桌面端依然在后台拉起整套浏览器渲染进程、GPU 进程和 LSP 语言服务。

我们在 Apple Silicon macOS 上按活动监视器真实物理内存口径（`phys_footprint`）实测：

| 形态 | 进程数 | 真实物理内存 (`MEM`) | 说明 |
| :--- | :--- | :--- | :--- |
| **Antigravity 桌面端** | 19 | **1,726 MB** | 渲染器+GPU 占 950 MB，LSP 占 493 MB |
| **Codex / ChatGPT 桌面端** | 21 | **1,503 MB** | 底层 `.codex` 仅占 177 MB，88% 是壳子开销 |
| **Cursor 关闭窗口后残留** | 11 | **1,571 MB** | 10 个 `agent-cli` 孤儿进程未释放 |
| **Claude Code CLI** | 1 | **103 MB** | 纯 CLI 常驻 |
| **Agy CLI** | 1 | **76 MB** | 比桌面端省 22 倍 |
| **`codex app-server`** | 4 | **40.4 MB** | JSON-RPC 协议模式，比桌面端省 37 倍 |
| **`codex` CLI** | 1 | **10.0 MB** | 纯 Rust CLI |

**AirCursor 的设计目标很简单**：砍掉代码编辑器、LSP 和一切视觉特效开销，只做一层百兆以内的极薄原生/Tauri 壳子，直接驱动本机的 `codex`、`claude`、`agy` 等 CLI：

$$\text{AirCursor 总内存} = \text{极薄窗口壳 (~90 MB)} + \text{当前打开的活跃 CLI 进程（关任务立毁，0 孤儿残留）}$$

## 核心特性

- **性能压倒一切**：Svelte 5 无虚拟 DOM 编译 + 手写极简扁平 CSS（0 `backdrop-filter` 毛玻璃、0 空闲动画、空闲 0% CPU/GPU）+ 动态高度虚拟滚动（哪怕单对话 5,000 条消息，真实挂载 DOM 始终锁在 ~20 个以内）。
- **不写代码的工作流**：
  - 左栏管理多个项目任务与底层 CLI 引擎，关闭任务立即清理对应进程组；
  - 工具执行过程折叠为 3 行摘要，大段日志直接流式落盘到 `~/.air-cursor/logs/`，绝不撑爆前端内存；
  - 清晰的权限确认（允许 / 拒绝）、人话改动总结、一键调用系统浏览器打开预览（绝不内嵌多余吃内存的浏览器）、每轮自动静默 Git 快照支持**一键退回上一版**。
- **左下角实时内存监控**：实时展示 `壳 + 活跃 CLI` 物理内存足迹与挂载 DOM 节点数。

## 目录与模块结构

- [`src/`](./src)：极轻 Svelte 5 前端层（内置离线模拟器与 `+2000 条` 虚拟列表压测按钮）
- [`src-tauri/src/stream/`](./src-tauri/src/stream/mod.rs)：高频日志直写磁盘 + 16ms（60Hz）IPC 帧合并管线
- [`src-tauri/src/process/`](./src-tauri/src/process/mod.rs)：常驻 CLI 进程池与 Unix 进程组零孤儿清理
- [`src-tauri/src/storage/`](./src-tauri/src/storage/mod.rs)：单写线程 SQLite WAL 存储与影子 Git 索引无损回滚
- [`src-tauri/src/telemetry/`](./src-tauri/src/telemetry/mod.rs)：macOS 内核级零分配 `ri_phys_footprint` 内存采集

## 本地开发与自举（正式版 + 实时热更开发版）

```bash
bun install
bun run dev          # 仅启动前端与内置模拟器 (http://localhost:1420)
bun run app:install  # 构建并原子安装正式版到 /Applications/AirCursor.app
bun run dev:app      # 启动实时热更开发版 AirCursor Dev（与正式版并行运行）
```

两套通道彻底隔离，可以直接在正式版里驱动 AGY / Codex 迭代 AirCursor 自身：
- **正式版 `AirCursor`**（`/Applications/AirCursor.app`，`dev.aircursor.app`）：数据目录 `~/.air-cursor`，静态内嵌前端，不随源码变动重启。
- **开发版 `AirCursor Dev`**（`bun run dev:app`，`dev.aircursor.app.dev`）：数据目录 `~/.air-cursor-dev`（也可通过 `AIRCURSOR_DATA_DIR` 指定），前端走 Vite HMR 毫秒级热更，Rust 源码保存时自动重编并只重启开发版窗口。

## License

MIT
