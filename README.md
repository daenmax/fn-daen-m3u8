# Daen的m3u8

飞牛 fnOS 原生应用：基于 **N_m3u8DL-RE** 的 M3U8 下载器，支持任务队列、实时进度、日志、目录授权，x86_64 / ARM64 双架构。

> 应用 ID：`fn-daen-m3u8`  
> 当前版本：1.0.0  
> 这是旧版 `Daen的m3u8下载器` 的完全重构版，**不兼容旧数据**。

![下载完成](doc/image/3.png)

<p align="center"><sub>下载完成：任务组进度、输出文件与保存位置</sub></p>

## 目录

- [主要变化](#主要变化相对旧版)
- [功能](#功能)
- [界面预览](#界面预览)
- [环境要求](#环境要求)
- [安装](#安装)
- [使用](#使用)
- [任务与队列](#任务与队列)
- [设置](#设置)
- [下载目录与权限](#下载目录与权限)
- [卸载](#卸载)
- [构建](#构建)
- [常见问题](#常见问题)
- [项目结构](#项目结构)
- [更新日志](#更新日志)
- [English](#english)

---

## 主要变化（相对旧版）

- 从 **CGI + Shell** 重构为 **Node.js 22 + 统一网关 Unix Socket** 常驻服务。
- 任务队列改由 Node 内部管理，不再使用 shell 锁文件；状态、进度、停止更准确。
- 进度从 N_m3u8DL-RE 的原始输出实时解析，下载中可以看到百分比与分片数。
- 设置移到应用内“设置”弹窗，不再依赖 wizard。
- 同时内置 x86_64 与 ARM64 两份 N_m3u8DL-RE，一个 fpk 通用。
- **卸载不再删除已下载的视频**（旧版会删）。
- appname 保持 `fn-daen-m3u8`，安装新版前请先卸载旧版。

## 功能

- 多行粘贴 m3u8 地址，一次提交归为一个任务组。
- 支持 `名称$地址`、`名称$地址$后缀` 写法。
- 每个任务组可设置文件夹名、线程数（1–64）。
- 同时下载数可配置（1–10），超出自动排队。
- 任务状态：等待中 / 下载中 / 已完成 / 失败 / 已停止 / 已中断。
- 实时进度百分比 + 分片数；完成后递归扫描并列出输出文件。
- 查看/复制任务日志；失败/停止/中断可重试。
- 停止单个任务、删除任务、删除任务组、清空已结束、清空全部。
- 下载目录：data-share 共享目录 + 应用设置中授权的目录。
- 深/浅色、毛玻璃、桌面与手机响应式。

## 界面预览

> 截图中的站点地址、域名、目录与影片名称仅为测试环境示例。

### 应用中心

![应用中心](doc/image/0.png)

<p align="center"><sub>安装后显示「Daen的m3u8」，依赖 Node.js v22。</sub></p>

### 设置

![设置](doc/image/1.png)

<p align="center"><sub>默认线程数、同时下载数、刷新间隔、默认目录；运行环境会显示 N_m3u8DL-RE 与 ffmpeg 检测结果。</sub></p>

### 下载中

![下载中](doc/image/2.png)

<p align="center"><sub>任务组与单个任务的实时进度；这里 3 个任务并行下载，显示 30% 和 109/363 等分片进度。</sub></p>

### 任务日志

![任务日志](doc/image/4.png)

<p align="center"><sub>每个任务独立日志；可以看到临时目录、下载器输出和最终完成状态。</sub></p>

## 环境要求

- 飞牛 fnOS ≥ **1.2.1102**（统一网关 + `nodejs_v22` 运行时）。
- x86_64 或 ARM64 NAS。
- 能访问 m3u8 资源站与视频源。
- **ffmpeg 可选**：部分流需要 ffmpeg 合并；应用会检测并在设置里提示，缺失不阻止创建任务。
- 已在本人的 x86_64 fnOS 上实测通过（Node 22、ffmpeg 8.1.1）；ARM64 二进制已内置，但尚未在 ARM 真机验证。

## 安装

1. **先卸载旧版** `Daen的m3u8下载器`（旧版卸载会删除旧数据和旧下载，请先备份需要保留的视频）。
2. 在开发机运行 `build.bat`（或 `node scripts/build.js`）。
3. 在飞牛应用中心安装 `build/fn-daen-m3u8.fpk`。
4. 打开「Daen的m3u8」。

> 本地构建默认是**未签名**包，安装时系统可能提示第三方应用风险，属于预期行为。
> 正式签名：`fnpack cert import -key developer.key -crt developer.crt`，再运行 `build.bat --sign`。

## 使用

1. 打开资源站（应用内也提供了快捷链接）：
   - 非凡资源网 <http://www.ffzy.tv/>
   - 量子资源网 <http://www.lzizy.com/>
   - 无尽资源网 <https://www.wujinzy.cc/>
2. 找到 m3u8 地址，复制“名称$链接”或“名称$链接$后缀”。
3. 粘贴到「新建下载任务」文本框，每行一个。
4. 选择下载目录，可选填文件夹名与线程数。
5. 点「开始下载」。

## 任务与队列

- 点「开始下载」后立即创建任务；最多同时下载 `同时下载数` 个，其余显示“等待中”并给出排队位置。
- 任务结束后自动启动下一个等待任务。
- 「停止」只终止当前下载器；「重试」会生成一个新任务（保留原 URL/名称/线程/目录）。
- 「移除任务」「删除任务组」「清空已结束」「清空全部」只删除任务记录、日志和临时文件，**不会删除已下载的视频**。
- 应用停止或重启时，正在下载/等待的任务会标记为“已中断”，不会自动续传。
- 下载中的临时分片位于 `TRIM_PKGVAR/tasks/<任务ID>/tmp`，不会写进下载目录。

## 设置

| 字段 | 说明 |
|---|---|
| 默认线程数 | 新建任务时的初始值，1–64，默认 20 |
| 同时下载数 | 最多同时下载的任务数，1–10，默认 5 |
| 刷新间隔 | 任务列表轮询间隔，1–300 秒，默认 2 |
| 默认下载目录 | 空表示自动使用第一个可用目录 |
| 运行环境 | 显示 N_m3u8DL-RE 架构/路径/是否存在，以及 ffmpeg 检测结果 |

## 下载目录与权限

- 应用会声明两个共享目录：`fn-daen-m3u8` 和 `fn-daen-m3u8/data`，后者是默认下载位置。
- 需要下载到其他位置时，在飞牛「应用设置 → 访问权限」中授权目录，应用会自动列出。
- 应用以专用包用户运行，只允许写入授权目录；会拒绝符号链接逃逸和越界路径。

## 卸载

- 停止所有下载进程。
- **保留** `TRIM_PKGVAR` 中的设置/任务记录，以及共享目录/授权目录中的视频文件。
- 重装后可继续使用；如需彻底清理，请手动删除应用数据目录和视频。

## 构建

> 需要 **fnpack 1.3.4+**：<https://developer.fnnas.com/docs/cli/fnpack/>
> Windows 下载 `fnpack-<版本>-windows-amd64`，把文件名改为 `fnpack.exe`。
> **每次开新项目都重新下载最新版**。

```bat
build.bat          :: 组装 stage -> fnpack build --nosign -> build\fn-daen-m3u8.fpk
build.bat --sign   :: 使用已导入的开发者证书签名
clean.bat          :: 已有 fpk 备份到 .trash\ 后删除 build\
```

- 构建脚本会检查 fnpack 版本、后端 JS 语法、图标，并把 `cmd/*`、`run_n18.sh` 统一为 LF + 0755。
- 包内同时包含 `app/bin/linux-x64/N_m3u8DL-RE` 与 `app/bin/linux-arm64/N_m3u8DL-RE`。
- 预计包体约 16MB。

## 常见问题

| 现象 | 处理 |
|---|---|
| 安装后打不开 / 两个同名应用 | 先卸载旧版，再安装新版；appname 相同 |
| 提示“没有可用的下载目录” | 在飞牛应用设置 → 访问权限里授权目录，或使用 data-share |
| 提示“下载目录不在授权范围内” | 重新选择目录，或先在应用设置里授权 |
| ffmpeg 未检测到 | 部分流无法合并；安装 ffmpeg 或在日志中确认具体错误 |
| 任务一直等待 | 检查“同时下载数”，或前面任务是否卡住 |
| 进度长时间 0% | N_m3u8DL-RE 按已完成分片计数，首个分片完成前可能为 0%；稍等会开始增长 |
| 任务失败 | 点“查看日志”，常见原因是地址失效、需要 Referer、需要 ffmpeg |
| 应用停止后任务中断 | 设计如此，不自动续传；可手动重试 |
| ARM 设备能否用 | 包内包含 linux-arm64 二进制，但尚未在 ARM 真机实测 |
| 安装提示未签名 | 本地调试包默认未签名；正式发布请导入证书后 `build.bat --sign` |

## 项目结构

```text
manifest
cmd/main                     start / stop / status
config/                      privilege、resource（data-share）
app/ui/                      桌面入口与图标
app/bin/linux-x64/           N_m3u8DL-RE（x86_64）
app/bin/linux-arm64/         N_m3u8DL-RE（ARM64）
app/bin/run_n18.sh           ulimit + exec 包装
app/server/                  Node 后端（零第三方依赖）
app/server/public/           前端页面
doc/image/                   README 截图
scripts/                     构建与清理逻辑
updateLog/                   版本更新日志（中英）
```

## 更新日志

- [1.0.0 中文](updateLog/1.0.0_zh_cn.md)
- [1.0.0 English](updateLog/1.0.0_en.md)

---

## English

A native fnOS M3U8 downloader powered by **N_m3u8DL-RE**, with a task queue, live progress, logs, directory authorization, and both x86_64 / ARM64 binaries.

> App ID: `fn-daen-m3u8`  
> Version: 1.0.0  
> This is a full rewrite of the old `Daen的m3u8下载器`; it does **not** migrate old data.

### Highlights

- Node.js 22 + unified gateway Unix socket (replaces CGI + shell).
- In-process task queue with configurable concurrency; accurate waiting/running/stopped states.
- Progress parsed live from N_m3u8DL-RE output (percentage + segment count).
- Settings moved into an in-app modal.
- Bundles N_m3u8DL-RE for both `linux-x64` and `linux-arm64`; selected automatically at runtime.
- **Uninstall keeps downloaded videos** (the old version deleted them).
- Same appname as the old version: uninstall the old app first.

### Screenshots

See the [界面预览](#界面预览) gallery above for the app center, settings, active downloads, completed tasks and task log.

### Requirements

- fnOS ≥ **1.2.1102** (unified gateway + `nodejs_v22`).
- x86_64 or ARM64 NAS.
- Network access to your M3U8 sources.
- **ffmpeg is optional** but required for some streams; the app detects it and shows a warning.
- Verified on x86_64 fnOS with Node 22 and ffmpeg 8.1.1; the ARM64 binary is bundled but has not been tested on real ARM hardware yet.

### Install

1. **Uninstall the old app first** (its uninstall removes old data/downloads; back up anything you need).
2. Run `build.bat` (or `node scripts/build.js`).
3. Install `build/fn-daen-m3u8.fpk` from App Center.
4. Open **Daen的m3u8**.

Local builds are unsigned by default. For a signed package, import a developer certificate with `fnpack cert import -key developer.key -crt developer.crt`, then run `build.bat --sign`.

### Usage

1. Open one of the resource sites (quick links are also in the app).
2. Copy a link in the form `name$url` or `name$url$suffix`.
3. Paste one link per line into the new-task box.
4. Choose a download directory, optional folder name and thread count.
5. Press Start.

### Behavior

- Tasks beyond `max concurrent` wait in a FIFO queue and start automatically when a slot frees.
- Stop terminates the current downloader; Retry creates a new task with the same URL/name/threads/directory.
- Remove task / delete group / clear finished / clear all only remove task records, logs and temp files — **never downloaded videos**.
- Stopping or restarting the app marks running/waiting tasks as `interrupted`; they are not resumed automatically.
- Temp segments live under `TRIM_PKGVAR/tasks/<task-id>/tmp`, not in the download folder.

### Settings

| Field | Description |
|---|---|
| Default threads | Initial value for new tasks, 1–64, default 20 |
| Max concurrent | Maximum simultaneous downloads, 1–10, default 5 |
| Refresh interval | Task list polling interval, 1–300 s, default 2 |
| Default directory | Empty = first available directory |
| Runtime info | N_m3u8DL-RE arch/path/existence and ffmpeg detection |

### Directories

- Two data-share folders are declared: `fn-daen-m3u8` and `fn-daen-m3u8/data` (default downloads).
- To download elsewhere, authorize the folder in fnOS App Settings → Access Permissions.
- The app runs as a dedicated package user and rejects paths outside authorized folders.

### Uninstall

- Stops all downloader processes.
- Keeps settings/task records in `TRIM_PKGVAR` and keeps downloaded videos.
- Remove those manually if you want a clean wipe.

### Build

Requires **fnpack 1.3.4+**: <https://developer.fnnas.com/docs/cli/fnpack/>.
On Windows, download `fnpack-<version>-windows-amd64` and rename it to `fnpack.exe`.

```bat
build.bat          :: stage -> fnpack build --nosign -> build\fn-daen-m3u8.fpk
build.bat --sign   :: sign with the imported developer certificate
clean.bat          :: back up existing fpk to .trash\ then remove build\
```

### Troubleshooting

| Symptom | Fix |
|---|---|
| App won't open / duplicate app | Uninstall the old version first; appname is the same |
| “No available download directory” | Authorize a folder in App Settings → Access Permissions |
| “Directory is not authorized” | Pick an authorized directory |
| ffmpeg not found | Some streams need it; install ffmpeg or check the task log |
| Tasks stay waiting | Check max concurrent and whether earlier tasks are stuck |
| Progress stays at 0% for a long time | N_m3u8DL-RE counts completed segments; the first one may take a while |
| Task failed | Open the log: expired URL, missing Referer, or ffmpeg are common causes |
| Tasks interrupted after app stop | By design; retry manually |
| ARM support | `linux-arm64` binary is bundled but not yet tested on real ARM hardware |
| Unsigned package warning | Local builds are unsigned; import a certificate and use `build.bat --sign` |
