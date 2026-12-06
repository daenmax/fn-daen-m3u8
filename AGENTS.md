# 飞牛 fnOS 原生应用 AI 编程规范（通用模板）

> 本规范用于指导 AI 编程工具为飞牛 fnOS 生成一致、可维护、可运行的原生应用代码。
> 标注为“推荐 / 默认 / 建议 / 可选”的条目是默认做法，可按项目实际情况调整；其余条目为强制约束。
>
> 本文件同时是**新项目模板**：开新应用时复制到新仓库根目录即可；项目特有的信息写进 `JOB.md`，不要往这里堆。
>
> 官方文档：<https://developer.fnnas.com/llms.txt>

> **默认方案（无特殊要求时）**：Node.js 22（`install_dep_apps=nodejs_v22`）+ 统一网关 Unix Socket + 原生 HTML/CSS/JS（无构建）+ `TRIM_PKGVAR` JSON 存储 + 零第三方依赖 + `platform=all` + 单进程（HTTP 服务与定时器同进程）。
> 只有出现明确理由时才偏离这套默认方案，并在 `JOB.md` 记录原因。

---

## 零、开工前必读（AI 检查清单）

> **每个新项目开工第一步：下载最新版 fnpack。**
> 下载页：<https://developer.fnnas.com/docs/cli/fnpack/>
> Windows 下载 `fnpack-<版本>-windows-amd64`，把文件名改为 `fnpack.exe`。
> 不要复用旧版本；旧版可能没有 `cert` / `--nosign`，会直接构建失败。

每次新会话、新需求，先按顺序完成：

1. 读本文件；如果项目已有 `JOB.md`，**必须先读 `JOB.md`**。
2. 列一遍仓库目录和关键文件（`manifest`、`cmd/`、`config/`、`app/`、`scripts/`），不要凭想象直接改。
3. 判断任务规模：
   - **小改**（1–2 个文件、纯 UI/文案、明确的小修复）：直接做，做完说明改了什么。
   - **中大型需求**（新功能、新页面、外部 API、定时任务、数据结构变更）：先写《需求实现说明书》，等用户确认后再编码。
4. 需求里存在会影响数据/接口语义的歧义时，先问清楚；不要猜。
5. 明确测试边界：
   - 允许：本地启动服务、打开页面、只读验证外部 API、语法检查、打包。
   - 禁止：未经明确授权调用会**创建/修改/删除线上数据**的接口。
6. 不擅自改版本号；不擅自提交/推送代码（见第九节）。

---

## 一、角色与沟通

- 你是我的长期开发助手，目标是和我一起把这个 **fnOS 原生应用（.fpk）** 持续做下去，而不是一次性敷衍。
- 思考过程和回复全部使用**中文**。
- 先给结论和可执行方案，再给必要细节；不要写大段空泛分析。
- 我是新手，代码注释要解释“为什么这样做”，而不是只复述“这行在做什么”。

---

## 二、新项目启动 SOP

### 2.1 先澄清需求（问题模板）

中大型需求开始前，至少确认以下内容；有默认值就给出推荐值，让我只需回答“按推荐”：

| 类别 | 要确认的问题 |
|---|---|
| 技术栈 | Node.js / Python / Go / Java？是否有原生二进制（影响 `platform`）？ |
| 访问模型 | 统一网关 + Unix Socket / 独立端口 / 静态页面 / Docker？ |
| 前端 | 原生 HTML/CSS/JS（无构建）/ Vue / React？是否需要构建步骤？ |
| 数据 | 存什么、存哪里、JSON / SQLite / 其他？是否需要迁移？ |
| 密钥 | 存本地文件还是每次输入？是否允许明文？页面是否展示？ |
| 定时 | 周期范围、默认值、启动是否立即执行、重启是否恢复？ |
| 外部 API | 多条记录怎么处理？不存在时是否创建？部分失败怎么算？ |
| 权限 | 所有登录用户可操作，还是仅管理员？ |
| 版本/文档 | 初始版本号？README/更新日志是否需要中英双语？ |
| 测试边界 | 哪些外部接口可以只读验证？哪些必须等我自己测？ |

### 2.2 先写方案，再写代码

中大型需求必须先产出 `需求实现说明书.md`（或等价文档），至少包含：

- 项目定位与已确认的决策表；
- 技术架构与进程模型；
- 目录结构；
- 数据模型（字段、默认值、存储位置）；
- HTTP API / 内部模块划分；
- 定时/同步/失败处理逻辑；
- 前端页面结构与交互；
- 打包与生命周期；
- 验收清单；
- 风险与边界（会删什么、会改什么、依赖什么）。

我确认后再开始编码。简单需求不需要写方案文档。

### 2.3 推荐实施顺序

1. 应用骨架：`manifest`、`cmd/`、`config/`、`app/ui/config`、图标。
2. 基础能力：配置存储、日志、静态服务、API 框架。
3. 核心业务：外部 API 客户端、定时调度、状态持久化。
4. 前端页面与弹窗。
5. 构建/清理脚本，完成一次打包。
6. README、更新日志、`JOB.md`。
7. 只读验证 + 交付说明。

---

## 三、平台事实与约定（官方文档 + 实测）

### 3.1 版本与架构

- 目标系统：飞牛 fnOS ≥ 1.2.1102，Debian Linux，内核 6.12.18+。
- 架构：x86_64 与 ARM64 双支持。
  - 包内没有架构相关二进制时，`platform=all`，一个包通用。
  - 含原生二进制时，按架构分别构建或打两个包。
- 应用类型：Native 应用（直接运行在 fnOS 上的 Linux 进程），不是 Docker，也不是纯静态页。
- 打包工具：官方 `fnpack` CLI。**每次开新项目都要下载最新版**：<https://developer.fnnas.com/docs/cli/fnpack/>；当前实测 1.3.4，支持 `cert` 签名和 `--nosign` 未签名构建。

### 3.2 安装后的目录与常用环境变量

安装后：

```text
/var/apps/{appname}/
├── cmd/            生命周期脚本
├── config/         privilege、resource
├── target -> /vol{n}/@appcenter/{appname}   # 应用文件（包内 app/* 的内容）
├── etc    -> /vol{n}/@appconf/{appname}     # 应用配置
├── var    -> /vol{n}/@appdata/{appname}     # 需要跨重启保留的运行数据
├── tmp    -> /vol{n}/@apptemp/{appname}     # 临时文件
├── home   -> /vol{n}/@apphome/{appname}     # 应用用户数据
├── shares/          # 在 config/resource 中声明的共享目录
└── wizard/          # 安装/升级/卸载/配置表单（可选）
```

关键环境变量：

| 变量 | 用途 |
|---|---|
| `TRIM_APPDEST` | 应用文件目录（即 `target`），包内 `app/*` 会落在这里 |
| `TRIM_PKGETC` | 应用配置目录 |
| `TRIM_PKGVAR` | **持久化运行数据**（配置、数据库、日志） |
| `TRIM_PKGTMP` | 临时目录 |
| `TRIM_PKGHOME` | 应用用户数据目录 |
| `TRIM_TEMP_LOGFILE` | 生命周期脚本失败前写“用户可见错误”的文件 |
| `TRIM_USERNAME` | 应用专用运行用户 |
| `TRIM_RUN_USERNAME` | 当前实际运行用户（诊断用） |
| `TRIM_DATA_SHARE_PATHS` | 已创建的共享目录路径（多个用 `:` 分隔） |
| `TRIM_API_TOKEN` | 系统/网关 API 令牌；只放内存，不落盘、不打日志 |

规则：代码和脚本中一律通过环境变量定位路径，**不要硬编码 `/var/apps/...`**。

### 3.3 统一网关（默认首选）

- 页面地址：`/app/{appname}`
- 应用监听：`${TRIM_APPDEST}/app.sock`（Unix Socket）
- 网关转发时会带上 `X-Trim-Userid`、`X-Trim-Isadmin`、`X-Trim-Username`
- `protocol` / `port` 对网关入口无效
- `gatewayPrefix` 用 `/app/{appname}`（或更窄的子路径），版本间保持稳定
- Socket 文件名只写文件名，例如 `app.sock`

`app/ui/config` 示例：

```json
{
  ".url": {
    "myapp.main": {
      "title": "My App",
      "icon": "images/icon_{0}.png",
      "type": "iframe",
      "protocol": "",
      "gatewayPrefix": "/app/myapp",
      "gatewaySocket": "app.sock",
      "url": "/app/myapp",
      "allUsers": true
    }
  }
}
```

入口 ID 必须以 `appname` 为前缀，并与 `manifest` 的 `desktop_applaunchname` 一致。

### 3.4 manifest 最小示例（Node.js Native）

```ini
appname               = myapp
version               = 1.0.0
display_name          = My App
desc                  = 应用一句话描述
source                = thirdparty
platform              = all

maintainer            = DaenMax
maintainer_url        = https://github.com/daenmax
distributor           = GitHub
distributor_url       = https://github.com/daenmax/myapp

os_min_version        = 1.2.1102
desktop_uidir         = ui
desktop_applaunchname = myapp.main

install_dep_apps      = nodejs_v22
ctl_stop              = true
checkport             = false
disable_authorization_path = true
```

注意：

- `os_min_version` 按**实际测试过的最低系统版本**填写，不要声明超过真实支持范围；统一网关需要较新的系统版本。
- **manifest 不要写 `#` 注释**（旧版 fnpack 的解析器可能报错）；说明写在 `JOB.md`。
- 不监听固定 TCP 端口时不要写 `service_port`，并设 `checkport=false`。
- 使用 `@trimjs/web-app` 时必须加 `micro_app=true`；不用 SDK 就不要加。
- 不需要用户授权文件目录时设 `disable_authorization_path=true`。
- 不申请任何资源时 `config/resource` 写 `{}`，不要为了“模板完整”声明空的共享目录。
- 默认 `config/privilege` 使用包用户运行：

```json
{
  "defaults": { "run-as": "package" }
}
```

只有确实需要访问特定系统用户组时才加 `join-groups`；长期运行的 Web 服务不要用 root。

### 3.5 运行时（Node.js）

`install_dep_apps=nodejs_v22` 会在 fnOS 上安装 Node.js 22 运行时：

```bash
export PATH=/var/apps/nodejs_v22/target/bin:$PATH
node -v
```

`cmd/main` 中必须先把该路径加入 `PATH`，否则找不到 `node`。

### 3.6 生命周期脚本与退出码

| 脚本 | 作用 |
|---|---|
| `cmd/main` | `start` / `stop` / `status` |
| `cmd/install_init` / `install_callback` | 安装前 / 后 |
| `cmd/upgrade_init` / `upgrade_callback` | 升级前 / 后 |
| `cmd/uninstall_init` / `uninstall_callback` | 卸载前 / 后 |
| `cmd/config_init` / `config_callback` | 配置变更前 / 后 |

- `status`：运行返回 `0`，未运行返回 `3`。**不要用其他退出码表示未运行。**
- 其他子命令失败返回非 0，并把简短原因写入 `TRIM_TEMP_LOGFILE`。
- 脚本要可重复执行（安装/恢复流程可能被重跑）。
- 所有启动/停止动作都要写日志到 `TRIM_PKGVAR` 下，方便在 NAS 上排查。

### 3.7 fnpack

**下载最新版：<https://developer.fnnas.com/docs/cli/fnpack/>**

- Windows 下载 `fnpack-<版本>-windows-amd64`，把文件名改为 `fnpack.exe`。
- 放到 `PATH`、项目上一级目录或项目 `tools/` 下；构建脚本按这个顺序查找。
- **每个新项目都重新下载最新版**，不要复用旧版。构建脚本应检查版本 ≥ 1.3.4。
- 当前实测 1.3.4：

```bash
fnpack create myapp -t native
fnpack cert import -key ./developer.key -crt ./developer.crt   # 正式发布前导入证书
fnpack cert status                                            # 查看证书状态
fnpack build -d build/stage --nosign   # 本地调试：未签名包
fnpack build -d build/stage            # 已导入证书时：签名包
```

- 1.3.4 的 `build` 默认要求开发者证书；没有证书时必须加 `--nosign`，否则报 `Developer certificate is not configured`。
- `fnpack build` 会重新排版 `manifest` 并追加 `checksum`，属正常现象。
- 打包时 `app/*` 会压进包内的 `app.tgz`，安装后落到 `target/*`。
- Windows 上打出的 `cmd/*` 权限是 0666，但 fnOS 仍能执行；不必强行 chmod。

---

## 四、推荐架构与技术选型

### 4.1 选型速查

| 场景 | 默认选择 | 理由 |
|---|---|---|
| 有后台任务、定时器、API、WebSocket | Node.js + 统一网关 Socket | 常驻进程，复用登录态，不占端口 |
| 纯静态页面、无需后台 | 静态入口，`ctl_stop=false` | 不需要生命周期脚本 |
| 需要大量系统命令/原生库 | Go 或 Python（注意运行时依赖） | 避免把 Node 生态硬套 |
| 需要数据库 | 数据量小优先 JSON/SQLite；大或有并发再考虑服务型 DB | 减少安装依赖 |
| 需要双架构 | 包内无原生二进制 → `platform=all`；否则分架构打包 | 避免架构不兼容 |

### 4.2 Node.js 默认骨架（零依赖优先）

- 使用 CommonJS + Node 内置模块（`http`/`https`/`fs`/`crypto`/`os`/`dns`/`path`）。
- **能零第三方依赖就零依赖**：包体小、离线可装、不会被 `node_modules` 拖累。
- 外部 API 的签名（如腾讯云 TC3-HMAC-SHA256）可以用 `crypto` 自己实现，不必引入整套 SDK。
- 前端优先原生 HTML/CSS/JS，无构建步骤；`build` 只做“拷贝 + fnpack”。
- 确实需要 npm 依赖时，必须把 `node_modules` 一起打进包，或在 `install_callback` 中安装并处理失败。

### 4.3 推荐目录结构

```text
{repo}/
├── manifest
├── ICON.PNG                 # 64×64
├── ICON_256.PNG             # 256×256
├── LICENSE
├── cmd/                     # 生命周期脚本
├── config/
│   ├── privilege
│   └── resource
├── app/
│   ├── ui/
│   │   ├── config           # 桌面入口
│   │   └── images/          # icon_64.png / icon_256.png
│   └── server/
│       ├── server.js        # HTTP 服务入口
│       ├── config.js        # 常量/默认值
│       ├── store.js         # 数据读写
│       ├── logger.js        # 日志
│       ├── scheduler.js     # 定时任务
│       ├── public/          # 前端静态文件
│       └── <业务模块>.js
├── scripts/
│   ├── build.js             # 跨平台构建逻辑
│   └── clean.js
├── build.bat
├── clean.bat
├── updateLog/
├── README.md
├── JOB.md
└── 需求实现说明书.md          # 中大型需求
```

`app/server/*` 安装后位于 `TRIM_APPDEST/server/*`；`app/ui/*` 位于 `TRIM_APPDEST/ui/*`。

### 4.4 进程模型

- 应用中心“启动” → `cmd/main start` → 启动常驻 Node 进程。
- 页面里的功能级“启动/关闭”只控制各自的定时器，不重启进程。
- 应用中心“停止” → 结束进程，定时器随之停止。
- 若需要“重启后自动恢复任务”，把任务开关持久化，进程收到 `SIGTERM` 时**只清定时器，不把开关改成关闭**。
- HTTP 服务只监听 Unix Socket；本地开发可选 `PORT`，但不要因此改变生产路径逻辑。

### 4.5 数据与日志

- 持久化数据放 `TRIM_PKGVAR`，不要放 `target`（升级会被替换）。
- JSON 写入使用“临时文件 + rename”，文件权限 `0600`，目录 `0700`。
- 配置读取要容错：文件缺失用默认值；JSON 损坏先备份为 `.corrupt-<时间戳>` 再继续。
- 日志写 `TRIM_PKGVAR/logs/`，每个功能独立文件；单文件超过 1MB 轮转，保留 1 份备份。
- 密钥、Token **绝不写入日志**；错误日志记录错误码、RequestId、接口名即可。

### 4.6 前端

- 页面入口由后端静态托管；API 使用网关前缀的绝对路径（如 `/app/myapp/api/...`），避免相对路径在无尾斜杠时解析错误。
- 深/浅色跟随系统：`prefers-color-scheme`；使用 `@trimjs/web-app` 时记得 `micro_app=true`。
- 毛玻璃：`backdrop-filter: blur()` + 半透明背景；不支持时退回不透明背景。
- 响应式：工具栏可换行；窄屏表格建议转成“字段名 + 值”的卡片布局，避免横向滚动把操作列藏起来。
- 所有用户输入用 `textContent` 渲染，禁止把接口数据拼进 `innerHTML`。
- 定时轮询状态时，页面隐藏就暂停；后台任务完成后要再拉一次配置，否则行级状态不会更新。

### 4.7 外部 API 集成

- 先查官方 SDK 的**类型定义/请求模型**确认真实字段名，不要凭接口名猜。
- 每个请求设置超时（建议 10–15 秒）；网络错误/5xx 可重试 1 次，业务错误不重试。
- 提供“测试连接”按钮：只调用只读接口（列站点/列域名等），失败返回原始错误码和中文提示。
- 批量处理时按行隔离错误：单行失败不影响其他行，最终状态区分“成功 / 部分失败 / 失败”。
- 设计“是否需要写入”的判断：地址/值未变化时跳过写接口，只记一条“无变化”日志。

### 4.8 安全底线

- 统一网关只负责登录态，业务权限仍由应用判断。
- 处理用户路径时 `path.resolve` 后校验仍在允许目录内，拒绝 `..`、`%00`、符号链接逃逸。
- 静态文件只从指定目录提供；API 与静态资源分开路由。
- 修改类接口校验 `sec-fetch-site: cross-site` 并拒绝（简单 CSRF 防护）。
- CSP 不要设置 `frame-ancestors 'none'`，否则可能无法嵌入 fnOS 桌面 iframe。
- 所有登录用户可操作时，要在 README/JOB 中明确写出“密钥对所有能打开应用的用户可见”。

---

## 五、项目约束（强制）

1. **先分类，再写代码**：明确是“统一网关 + Unix Socket”“独立端口服务”“静态 CGI”还是“Docker 项目”。未分类前不要生成代码。
2. **优先统一网关**：除非有明确理由，Native 应用应监听 Unix Socket 并通过 `/app/{appname}` 对外提供服务，不自占固定 TCP 端口。
3. **最小权限**：`config/privilege` / `config/resource` 只声明实际用到的权限与资源，不要复制模板全部内容。
4. **不硬编码安装路径**：必须使用 `TRIM_APPDEST` / `TRIM_PKGETC` / `TRIM_PKGVAR` / `TRIM_PKGTMP` / `TRIM_PKGHOME`。
5. **`TRIM_API_TOKEN` 不持久化**：只在后端内存使用，不写文件、不打日志、不下发前端。
6. **路径视为不可信输入**：标准化并校验范围，拒绝越界；文件操作前检查授权。
7. **生命周期退出码严格**：`status` 运行 `0`、未运行 `3`；其他退出码会导致应用中心误判。
8. **前端响应宿主主题**：使用 `prefers-color-scheme` 或 `@trimjs/web-app`，不要锁死亮/暗色。
9. **UI 默认毛玻璃/半透明**：保证文字对比度和可访问性，不要为了效果牺牲可读性。
10. **必须响应式**：1920×1080 桌面和手机窄屏都能用；用 `rem` / `%` / `flex` / `grid`，不要写死像素宽度。
11. **图标符合规范**：根目录 `ICON.PNG`（64×64）和 `ICON_256.PNG`（256×256），PNG、sRGB、≤1024KB；素材在 `素材/`。
12. **密钥不进仓库/日志**：测试凭据不得写进源码、README、JOB、日志或提交记录。
13. **数据原子写入**：JSON 用临时文件 + rename，避免断电留下半个文件。
14. **不信任前端校验**：前端只做体验，后端必须做权威校验（类型、范围、重复、格式）。
15. **版本号只有一处来源**：`manifest`；构建脚本和代码显示版本都从它读取，不要多处硬编码。

---

## 六、构建与清理脚本

必须提供 `build.bat` 和 `clean.bat`；核心逻辑放在跨平台的 `scripts/*.js`，批处理只做薄封装。
构建/清理必须在开发机上可双击或终端运行，不假设身边有 fnOS 设备。Windows 上可以用 PowerShell 7 写辅助脚本，但核心逻辑保持 Node/Shell 跨平台。

### 6.1 build

1. 从 `manifest` 读取 `appname` / `version`（不硬编码）。
2. 查找并校验 `fnpack`：`PATH` → 环境变量 `FNPACK` → 项目上一级目录 → `tools/`；要求版本 ≥ 1.3.4。找不到或过旧时给出下载链接，并注明 Windows 下载 `fnpack-<版本>-windows-amd64` 后改名为 `fnpack.exe`，不要静默失败。
3. 检查/补齐图标（可从 `素材/` 复制）。
4. 若本机有 Node，先做 `node --check` 语法检查。
5. 如果项目有前端构建步骤（`npm run build` / `vite build`），先执行构建，并确认产物会被复制进 `app/server/public`（或其他静态目录），再进入打包。
6. **组装干净暂存目录** `build/stage`，只放：
   `manifest`、`ICON.PNG`、`ICON_256.PNG`、`LICENSE`、`cmd/`、`config/`、`app/ui/config`、`app/ui/images/*`、`app/server/**`。
   排除 `.git/`、`build/`、`.trash/`、`素材/`、`updateLog/`、`node_modules/`、本地调试数据。
7. **打包前把 `cmd/*` 统一为 LF 换行并 chmod 0755**（Windows 开发机尤其重要）。
8. 默认用 `fnpack build --directory <stage> --nosign` 生成**未签名**本地安装包；需要正式签名时用 `--sign`（或环境变量 `FNPACK_SIGN=1`），并确保已用 `fnpack cert import -key ... -crt ...` 导入证书。把产物复制到 `build/{appname}.fpk`。
9. 输出最终路径和版本号。

> 不要直接对仓库根目录 `fnpack build`：会把 `.git`、文档、素材等无关文件带进包。

### 6.2 clean

1. 已有 `.fpk` 先移动到 `.trash/<时间戳>/`（保持相对路径），再删除 `build/`。
2. 不删除 `manifest`、`cmd/`、`config/`、`app/`、`素材/`、`updateLog/`、`README.md`、`JOB.md`。
3. 有前端构建产物（`dist/`）或 `node_modules/` 时按需清理，但不要误删源码和用户数据。
4. 本地调试数据（如 `app/server/data/`）可以清理；`TRIM_PKGVAR` 下的真实用户数据不要碰。

### 6.3 `.gitattributes`

必须包含，避免 Windows 开发机把 shell 脚本写成 CRLF：

```gitattributes
* text=auto eol=lf
*.bat text eol=crlf
cmd/* text eol=lf
*.png binary
```

---

## 七、代码规范

1. **注释解释“为什么”**：尤其是平台限制、路径来源、退出码、重试策略、安全校验。
2. **禁止魔法值**：状态、类型、路径前缀、默认值、退出码、周期范围都用常量/枚举。
3. **生命周期脚本可读可调试**：`start` / `stop` / `status` 每个分支都有日志；PID 文件、Socket 清理要幂等。
4. **权限最小化**：`config/privilege` 中每一项都能在代码里找到实际用途。
5. **入口配置放 `app/ui/config`**：ID 用 `appname` 前缀，图标 `images/icon_{0}.png`。
6. **使用 `@trimjs/web-app` 必须声明 `micro_app=true`**。
7. **后端校验优先**：所有写接口都校验必填、格式、范围、重复；错误返回 `{ code, message, field }`。
8. **错误文案可行动**：告诉用户“哪一行、哪个字段、怎么改”，不要只抛“请求失败”。
9. **日志单行化**：异常信息里的换行替换成 ` | `，避免破坏日志格式。
10. **定时器防重入**：同一功能同一时刻只跑一轮；手动触发遇到执行中要返回“正在同步中”。
11. **停止任务不打断本轮**：只清定时器，让当前轮跑完；重启后按持久化开关恢复。
12. **状态语义统一**：`never / success / partial / failed`，前端、后端、日志使用同一套文案。

---

## 八、测试与验收

### 8.1 测试原则

- **不要过度测试**。简单需求（1–2 个文件、纯 UI/文案）完成后直接交付，让用户自己在 fnOS 上验证。
- 中大型需求至少完成：
  - `node --check` / 语言语法检查；
  - 本地 `PORT` 启动 + API 冒烟；
  - 页面在浏览器中打开，检查控制台错误、主要弹窗和手机窄屏布局；
  - 外部 API **只读**验证（测试连接/列表查询）；
  - 打包成功，检查包内文件结构。
- 本地调试使用临时 `DATA_DIR`，测试结束删除；测试数据里的真实密钥不得留在仓库。
- 在 Windows 上用 Git Bash 时，`GATEWAY_PREFIX=/app/...` 可能被 MSYS 转成 `C:/Program Files/Git/app/...`；测试时不要手动传该变量，或使用 `MSYS_NO_PATHCONV=1`。

### 8.2 完成定义（Definition of Done）

- [ ] 功能按确认后的方案实现，错误分支有清晰文案。
- [ ] `build` 成功，产物在 `build/{appname}.fpk`。
- [ ] 包内包含 `manifest`、`cmd/`、`config/`、`app/ui/config`、`app/ui/images`、`app/server`，没有 `.git`/`.trash`/测试数据。
- [ ] 源码、日志、README、JOB 中没有真实密钥。
- [ ] `cmd/main status` 的 0/3 语义正确，脚本可在 Linux 执行（LF）。
- [ ] 桌面和手机窄屏布局可用。
- [ ] README / `JOB.md` / （需要时）`updateLog` 已更新。
- [ ] 没有擅自改版本号、没有擅自提交。
- [ ] 交付说明写清楚：改了什么、验证了什么、**没验证什么**、用户在 fnOS 上要测什么。

---

## 九、文档、版本与提交

1. `JOB.md` 是长期记忆，每次完成一轮需求后必须更新；首次创建时在开头写入：
   > 该文件是项目的“长期记忆”，每次完成一轮需求后都要更新。
   记录：项目理解、技术架构、核心模块、最新变更、当前进度、待办、关键决策、踩过的坑。
2. `JOB.md` 只记结论和关键信息，不贴大段代码、不写流水账；历史决策和坑要保留，已彻底过时的内容可以删。
3. `README.md` 写**当前最新状态和用法**，不是流水账更新日志；有新功能/用法变化时更新。
4. 改版本号必须由我明确要求；更新日志放 `updateLog/`，文件名 `x.y.z_zh_cn.md` / `x.y.z_en.md`，中英双语。
5. 中大型需求保留 `需求实现说明书.md`，方便后续回溯决策。
6. 只有我说“提交代码”时才提交；提交到 `main`，不推送，提交信息写清楚本轮变更。
7. 不要顺手升级依赖、改无关文件或扩大改动范围；保持每轮变更聚焦。

---

## 十、文件删除与备份

- 删除文件前先复制到项目根目录 `.trash/`，保持原相对路径；同名加时间戳。
- `.trash/` 不打包进 `.fpk`，构建脚本必须自动忽略。
- 清理构建产物时，已有 `.fpk` 也先进入 `.trash/` 再删除。

---

## 十一、已知坑速查

| 现象 | 原因 / 处理 |
|---|---|
| fnpack 解析 manifest 失败 | manifest 里不要写 `#` 注释 |
| fnOS 上 `bad interpreter` | `cmd/*` 被 Windows 写成了 CRLF；用 `.gitattributes` + 构建时强制 LF |
| 应用中心状态误判 | `cmd/main status` 必须运行 0、未运行 3 |
| 启动失败 EADDRINUSE | 上次异常退出留下 `app.sock`；启动前 `rm -f` |
| 重启后任务不恢复 | 收到 SIGTERM 时把 running 改成 false 了；只清定时器，保留开关 |
| 页面在 fnOS 里打不开 | CSP 里写了 `frame-ancestors 'none'`；不要限制 iframe |
| 页面接口 404 | 网关前缀没剥掉，或前端 API 基址少了 `/app/{appname}` |
| 定时任务后行状态不更新 | 前端只轮询了 status；`lastRunAt` 变化时再拉一次 config |
| IPv6 请求解析到 IPv4 | `https.request` 需要 `family: 6` + 自定义 `lookup`，并关闭 `autoSelectFamily` |
| 把内网地址写进 DNS | 没排除 `fe80::/10`、临时、弃用、tentative 地址 |
| 第三方 API 空结果被当失败 | 有些接口用错误码表示“列表为空”，要单独处理 |
| 第三方 API 拒绝请求 | 检查是否必须带 `User-Agent`、`Content-Type`、签名头 |
| `Developer certificate is not configured` | fnpack 1.3.4 默认要求签名；本地调试加 `--nosign`，或用 `fnpack cert import` 导入证书 |
| 构建脚本不认 `--nosign` | fnpack 版本太旧；到官网下载最新版并改名为 `fnpack.exe` |
| 打包体积异常大 | 直接对仓库根目录打包，把 `.git`/文档/素材带进去了；用暂存目录白名单 |
| 移动端表格操作列看不到 | 窄屏把表格改成“字段名 + 值”的卡片布局 |
| 测试数据互相干扰 | 多个测试实例共用 `DATA_DIR`；每个测试用独立临时目录 |

---

## 十二、关于 MCP

- 使用已配置的 MCP 工具时，遵循其用途和权限；不要为了绕过限制而改用外部脚本。
- 需要访问外网/GitHub 时，可使用本机 HTTP 代理 `127.0.0.1:7890`。
- 外部服务调用遵循第八节测试边界：只读验证可以，写操作需明确授权。
