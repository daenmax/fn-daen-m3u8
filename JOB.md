> 该文件是项目的“长期记忆”，每次完成一轮需求后都要更新。

# JOB.md — Daen的m3u8

## 项目理解

- 应用名：Daen的m3u8（`fn-daen-m3u8`），飞牛 fnOS 原生应用。
- 目标用户：在 NAS 上下载 M3U8 视频、希望任务可排队/可查看进度/文件落在共享目录的家庭用户。
- 本版本是对旧版 `fn-daen-m3u8下载器`（CGI + Shell）的**完全重构**，不兼容旧数据。
- 旧版由用户自行卸载；新版 appname 与旧版相同，安装前必须先卸旧版。

## 技术架构

- Native 应用，Node.js 22（fnOS `nodejs_v22` 运行时）。
- 统一网关 `/app/fn-daen-m3u8` + Unix Socket `${TRIM_APPDEST}/app.sock`，不占 TCP 端口。
- 后端：CommonJS + Node 内置模块，零第三方依赖。
- 前端：原生 HTML/CSS/JS，无构建步骤、无 CDN；毛玻璃 + 深/浅色 + 响应式。
- 下载器：包内 `app/bin/linux-x64/N_m3u8DL-RE` 与 `app/bin/linux-arm64/N_m3u8DL-RE`（v0.6.0-beta），按 `process.arch` 选择。
- 任务：`TRIM_PKGVAR/tasks/<id>/task.json` + `log.txt` + `tmp/`。
- 设置：`TRIM_PKGVAR/settings.json`。
- 日志：应用日志 `TRIM_PKGVAR/logs/app.log`（1MB 轮转）。
- 下载文件：data-share `fn-daen-m3u8/data` 或应用设置授权目录。

## 核心模块

| 路径 | 职责 |
|---|---|
| `manifest` | appname `fn-daen-m3u8`、显示名 `Daen的m3u8`、`platform=all`、`nodejs_v22`、授权目录开关 |
| `cmd/main` | start/stop/status；写 `app_env.conf`、chmod 二进制、Node 常驻、0/3 退出码 |
| `cmd/config_callback` | 授权目录变化后更新 `app_env.conf` |
| `cmd/install_callback` | 首次写 env + chmod 二进制 |
| `cmd/uninstall_init` | 停止 Node/N_m3u8DL-RE，不删数据 |
| `config/resource` | data-share：`fn-daen-m3u8`、`fn-daen-m3u8/data` |
| `app/ui/config` | 入口 `fn-daen-m3u8.main`，gatewayPrefix/Socket |
| `app/server/server.js` | HTTP 静态服务、API 路由、优雅退出、启动信息 |
| `app/server/config.js` | 常量、默认值、范围、状态、媒体扩展名 |
| `app/server/store.js` | settings/task JSON 原子读写、ID、清洗异常值 |
| `app/server/dirs.js` | 读 `app_env.conf`、授权目录列表、默认目录、realpath 越界校验 |
| `app/server/validate.js` | URL/名称/文件夹/线程/设置/ID 校验 |
| `app/server/n18.js` | 架构选择、二进制/ffmpeg 检测、参数、spawn、进度解析、进程组 kill |
| `app/server/task-manager.js` | 队列、并发、子进程、进度、停止/重试/删除/清空、重启中断 |
| `app/server/api.js` | REST API、统一响应、CSRF 头检查 |
| `app/server/public/*` | 新建任务、任务组卡片、设置/日志/确认弹窗、轮询 |
| `scripts/build.js` | 组装 stage、检查 fnpack/语法/图标、打包 |
| `scripts/clean.js` | fpk 备份 `.trash/` 后清理 |

## 数据模型要点

- `settings.json`：`defaultThreads`（1–64）、`maxConcurrent`（1–10）、`refreshSeconds`（1–300）、`defaultDir`。
- `task.json`：id、gid、seq、url、name、threads、dir、folder、outDir、status、时间、exitCode、pid、progress、files、error、retryOf。
- 状态：`waiting / running / done / failed / stopped / interrupted`。
- 任务 ID：`t_YYYYMMDD_HHMMSS_xxxx`；组 ID：`g_YYYYMMDD_HHMMSS_xxxx`。
- 进度：从下载器输出的 `已完成/总数 百分比` 解析；每 2 秒或到 100% 写盘。

## 最新变更（1.0.0）

- 从旧版 CGI + Shell 完整重写为 Node + 统一网关。
- 新增 Node 内部队列、任务状态机、重试、清空已结束、设置弹窗、日志弹窗。
- 新增 x86_64 + ARM64 双二进制，一个 fpk 通用（`platform=all`）。
- 新增目录授权读取 `app_env.conf`，用户改授权后无需重启。
- 卸载改为保留下载文件/配置（旧版会删除）。
- 新增本次重构说明书：`需求实现说明书.md`。
- 复制 `AGENTS.md` 通用模板到本项目。
- **实测反馈修复（2026-12-05）**：
  - 任务对象漏了 `tmpDir`，导致 `--tmp-dir undefined`，临时分片被写进下载目录；已补上并从任务 id 推导。
  - N_m3u8DL-RE 在非 TTY 下把几百次进度重绘拼成无换行的一大段；现在从原始 stdout/stderr 尾部取**最后一个**进度匹配，并单独用 `onProgress` 更新。
  - 输出目录改为**递归扫描**，并按任务开始时记录的基线文件判断“本次新增/改写”，修复“下载完成但显示失败”和重试误判。
  - 超长进度拼接行不再写日志；错误提示过滤进度行；子进程设置 `TERM`，减少 `tput` 告警。
- **实测通过（2026-12-06）**：x86_64 fnOS 上完成 3 个地址 / 363 分片 / 10 线程 / 3 并发的真实下载，生成 `第01集.mp4` 等文件；ffmpeg 8.1.1 检测正常。
- **README 图文（2026-12-06）**：加入应用中心、设置、下载中、下载完成、任务日志共 5 张实测截图（`doc/image/0.png` ~ `4.png`），英文部分引用同一图库。

## 当前进度

- 已完成：应用骨架、后端、任务管理器、前端、构建/清理脚本、README、updateLog、JOB。
- 已完成验证：
  - 本地 Node 服务 + API（system/dirs/settings/tasks/log/retry/clear）；
  - 任务创建、校验、失败状态、日志读取；
  - 目录授权：`app_env.conf` 修改后无需重启即可生效；默认选 `/data`；撤销的目录立即被拒绝；
  - 用 mock 下载器验证：并发队列、进度解析、停止、重试、清空、重启中断、应用停止中断；
  - 浏览器检查桌面/手机布局、设置弹窗、日志弹窗；
  - fnpack 1.3.4 `--nosign` 打包成功，包内含两份二进制与 `cmd/main`；
  - **真实 x86_64 fnOS 实测通过**：3 个 m3u8 地址、363 分片、10 线程、3 并发，进度实时增长，完成后生成 mp4 并列出输出文件；应用中心安装、Socket 网关、授权目录、ffmpeg 8.1.1 均正常。
- 未完成/未验证：
  - ARM64 真机（只验证了 ELF 架构）；
  - `platform=all` 双架构包在 ARM 设备上的安装（x86 已安装成功）；
  - 应用停止/重启导致任务中断的真实设备复测（逻辑已有 mock 覆盖）。

## 待办事项

1. 如有 ARM 设备，验证 `linux-arm64` 二进制与安装。
2. 如 ARM 安装被拒，改为 x86 / arm 两个独立 fpk。
3. 视需要增加：Referer/UA 自定义、代理、下载速度、通知。
4. 后续版本更新时同步替换 README 截图。

## 关键决策

- **appname 与旧版相同**：用户先卸载旧版；不迁移数据；保持应用身份连续。
- **Node 队列替代 shell 锁**：状态准确、停止/重试/清空可控。
- **单包双架构**：`platform=all` + 运行时按 `process.arch` 选二进制；包体约 16MB。
- **零依赖**：包小、离线可装；仅用 Node 内置模块。
- **设置放应用内**：移除 wizard，减少配置页复杂度；目录授权仍用 fnOS 应用设置。
- **卸载保留下载**：避免误删用户视频；与旧版行为不同，README 已注明。
- **停止/重启标记中断不续传**：避免复杂的断点续传状态；用户可手动重试。
- **任务失败判定**：退出码 0 且输出目录有媒体文件才算完成；否则失败。

## 踩过的坑

1. **Windows 开发机不能执行 Linux 二进制**：本地只能验证 API/UI/失败路径；任务会报 `Exec format error`，属预期。
2. **fnpack 1.3.4 默认要求证书**：构建脚本默认 `--nosign`；正式签名先 `fnpack cert import -key ... -crt ...`。
3. **cmd 脚本必须 LF**：`.gitattributes` + 构建时强制转换；否则 fnOS 上 `bad interpreter`。
4. **二进制执行位**：Windows 打的包可能是 0666；`cmd/main start` 与 `install_callback` 会 `chmod 755`。
5. **appname 与旧版相同**：安装前必须卸载旧版；旧版卸载会删除旧数据和下载。
6. **`platform=all` 的文档限制**：官方建议 `all` 用于无架构二进制；本包含两份二进制，若安装被拒需改两个包。
7. **目录必须 realpath 校验**：防止符号链接把文件写到授权目录之外。
8. **`TRIM_DATA_ACCESSIBLE_PATHS` 不会实时进 Node**：通过 `app_env.conf` 持久化，每次列目录重新读取。
9. **Git Bash 路径转换**：本地测试 `DATA_DIR=/tmp/...` 会被 MSYS 转成 Windows 路径；用绝对 Windows 路径更稳。
10. **IAB 截图里“的”字显示为黑色**：属本地 In-app Browser 字体回退问题；CSS 颜色正常，fnOS 实际界面不受影响。
11. **Windows 盘符含冒号**：`TRIM_DATA_SHARE_PATHS` 用 `:` 分隔，本地用 `C:/...` 测试时会被拆错；`dirs.splitPaths` 已兼容“单个字母 + 冒号 + 斜杠”的盘符形式。
12. **`--tmp-dir undefined`**：任务对象创建时漏了 `tmpDir`，N18 把 `undefined` 当相对路径，临时分片全写进下载目录；已在创建/加载任务时补齐。
13. **N18 非 TTY 的进度是拼接的**：几百次重绘没有 `\r`/`\n`，按行解析只能拿到第一个 `0/N`；必须从原始 chunk 尾部取最后一个匹配。
14. **输出文件可能在子目录**：N18 会按保存名/流建子目录，只扫一层会误判“没有媒体文件”；已递归扫描。
15. **重试会看到上一次的文件**：只按时间过滤不可靠；现在启动时记录基线文件，结束后只认新增/改写。
16. **`tput: No value for $TERM`**：子进程未设置 TERM；现在注入 `TERM=xterm-256color`，减少告警。
