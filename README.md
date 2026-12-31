# VibeCore

VibeCore 现在是官方 Pi 仓库 `earendil-works/pi` 的**真实 GitHub fork**，并直接替换旧产品仓库 `Flowergloden/VibeCore` 的名称与定位，同时作为 VibeRPG 的独立 Git 插件仓库（含 `VibeCore.uplugin` 与 `Scripts/VibeCore/`）。

## 仓库身份与已核验远端状态

- 新 fork / 当前产品仓库：`https://github.com/Flowergloden/VibeCore`
  - 经 `gh repo view Flowergloden/VibeCore --json isFork,parent,url,defaultBranchRef` 实际核验：`isFork=true`，`parent` 为 `earendil-works/pi`。
  - GitHub 默认分支为 `vibecore`（通过 `gh repo edit Flowergloden/VibeCore --default-branch vibecore` 设置并核验）。
- 旧仓库归档：`https://github.com/Flowergloden/VibeCore-legacy`
  - 由旧 `Flowergloden/VibeCore` 重命名而来，未删除；其远端 `main` 已普通快进推送至迁移前本地 `main` 的 `96e751ecf4c1ac9ce40a3c466ff92778c5d69ad1`。
  - 迁移前本地 `main` SHA：`96e751ecf4c1ac9ce40a3c466ff92778c5d69ad1`（比旧远端多 3 个未推送提交）。
  - 迁移前旧远端 `origin/main` SHA：`303cc4fd7a04308fc6c145885c09c2c32b30c88d`。

## 阶段边界：新旧 API 临时共存

当前处于阶段 A（通用 Agent 运行时底座与显式诊断探针）：

- 新 Pi Agent 运行时将新增在 `Scripts/VibeCore/AgentRuntime/`（以及显式探针 `Scripts/VibeCore/AgentProbe/`）并通过 esbuild 产出 CommonJS bundle。
- 旧整包客户端 API（`Scripts/VibeCore/Core/` 的 `OpenAICompatibleClient`、`Chat`、`OpenAIWire` 与 `index.ts`）在本阶段**保留不删**，继续由 Demo（`import { ... } from 'VibeCore'`）使用，编译产物仍输出到项目根 `Content/JavaScript/VibeCore/`。
- 新旧 API 共存只是阶段 A 的过渡安排：阶段 B 做正式叙事 runtime 迁移，到**阶段 C** 才迁移 Demo 并删除旧公开 API。
- 本阶段不迁移正式 `ModelRuntimeEntry` / `model-runtime-bridge` 职责，不改原生 Store / FlowGraph / SaveGame 权威边界。

## 固定上游版本与四包闭包

- 上游仓库：`https://github.com/earendil-works/pi`
- 固定 release tag：`v1.12.0`
- 固定 commit：`145f6b3a1f9239e82e587ad60a17290227ae1b55`（`git rev-parse v1.12.0^{commit}` 已核对一致）
- 四包源码闭包（直接保留在仓库根 `packages/` 下，与 tag 内容逐字节一致，不改上游 agent/provider 源码）：
  - `packages/agent`（`@earendil-works/pi-agent-core`）
  - `packages/ai`（`@earendil-works/pi-ai`）
  - `packages/schema`（`@earendil-works/pi-schema`）
  - `packages/telemetry`（`@earendil-works/pi-telemetry`）
- 根 `package.json` **不声明 `workspaces`**，默认 `npm install` 不会安装整个 Pi monorepo；Pi 四包通过 tsconfig/esbuild alias 映射到本仓库 `packages/*/src` 源码，不从 npm 安装 `@earendil-works/*` 包。当前 npm 依赖闭包仅含 Jest / ts-jest / TypeScript / esbuild 等开发依赖，未安装 `@aws-sdk/client-bedrock*`、`@google/genai` 等未使用 Provider SDK；后续运行时 npm 最小依赖按实际 esbuild import 闭包再精确追加。
- 机器可读的上游与分支/remote 清单见 `UPSTREAM.json`。

## 分支与 remote 职责

### 分支

| 分支 | 指向与职责 |
| --- | --- |
| `main`（本地，跟踪 `origin/main`） | Pi 上游镜像分支；本地与 `origin/main` 对齐（当前为上游 `main` 的 `58ac65df2476a35430267a9d0c77fb9f9cb9a5a4`），用于从 `upstream` 同步上游历史。不强推远端 `main`。 |
| `vibecore`（本地与 `origin/vibecore`，GitHub 默认分支） | 产品下游分支，从 `v1.12.0`（`145f6b3a1f9239e82e587ad60a17290227ae1b55`）建立，包含 VibeCore 插件文件与下游适配提交。 |
| `legacy-vibecore`（远端 `origin/legacy-vibecore`） | 保存旧 VibeCore 完整历史，指向 `96e751ecf4c1ac9ce40a3c466ff92778c5d69ad1`。 |
| `pre-pi-main`（仅本地） | 迁移前本地 `main` 的本地标记，指向 `96e751ecf4c1ac9ce40a3c466ff92778c5d69ad1`，供回查与选择性恢复。 |

### Remotes

- `origin`：`https://github.com/Flowergloden/VibeCore.git`（fetch/push）——产品 fork，承载 `vibecore`、`main` 镜像与 `legacy-vibecore`。
- `upstream`：`https://github.com/earendil-works/pi.git`（fetch/push）——官方 Pi 上游，用于拉取上游提交与 tags（不向其推送）。

## 许可证与第三方声明位置

- Pi 上游 MIT 许可证：仓库根 `LICENSE`（MIT）。
- `pi-schema` 第三方声明目录：`packages/schema/THIRD_PARTY_NOTICES/`，其中实际许可证文件为 `packages/schema/THIRD_PARTY_NOTICES/typebox-LICENSE`。
- 各子包 `package.json` 亦声明 `"license": "MIT"`。后续 esbuild bundle 外部 npm 依赖的许可证文本收集由构建脚本任务补充。

## 后续上游同步方式

上游同步走 `upstream` → `main` 镜像 → merge 到 `vibecore`，不把无关历史合并进 `vibecore`，也不整树覆盖下游插件文件：

```bash
# 1. 拉取上游与 tags（带本地代理环境变量）
git fetch upstream --tags --prune

# 2. 更新本地 main 镜像（本地 main 跟踪 origin/main）
git checkout main
git merge --ff-only upstream/main

# 3. 切回产品分支并合并选定的上游 tag 或提交
git checkout vibecore
git merge <上游 tag 或 commit>

# 4. 审查并保留下游改动：根 package.json（无 workspaces）、tsconfig*.json、
#    jest.config.js、VibeCore.uplugin、Scripts/VibeCore/、README.md、UPSTREAM.json
```

如确认需要将本地镜像同步到 `origin/main`，在单独审查并授权后执行普通推送；不强推 `main`。

## 目录布局与构建 / 测试入口

```text
Plugins/VibeCore/
├── VibeCore.uplugin                 # Unreal 插件描述
├── UPSTREAM.json                    # 固定上游版本、分支与 remote 清单
├── LICENSE                          # MIT 许可证
├── package.json / package-lock.json # 无 workspaces 的精简 npm 配置
├── tsconfig.json                    # 旧插件 tsc 编译 + Pi 四包 paths 映射
├── tsconfig.runtime.json            # 新运行时/探针 noEmit 类型检查配置
├── tsconfig.jest.json               # ts-jest 使用的 CJS noEmit 配置
├── jest.config.js                   # 仅匹配 Scripts/VibeCore 测试，含 Pi 源码 moduleNameMapper
├── packages/                        # Pi 上游 monorepo 源码树（仅四包进入 VibeCore 闭包）
└── Scripts/                         # 与上游 scripts/ 在 Windows 下合并为同一物理目录
    └── VibeCore/                    # VibeCore 自有 TS 源码与 Jest 测试
        ├── Core/                    # 阶段 A 保留的旧整包客户端与测试
        └── index.ts                 # 旧公开入口（编译到 Content/JavaScript/VibeCore/）
```

注意：上游根目录同时存在 `scripts/` 与 `Scripts/`（Windows 大小写不敏感，落到同一物理目录，但 Git 路径无文件名冲突）。因此旧 `tsc` 的 `include` 限定为 `Scripts/VibeCore/**/*.ts`（并排除 `AgentRuntime` / `AgentProbe` 子树），Jest 的 `roots`/`testMatch` 也限定在 `Scripts/VibeCore/`，避免把上游脚本编入插件产物或误跑上游测试。

当前已实现的命令（在 `Plugins/VibeCore/` 下执行）：

```bash
npm install                    # 只安装根 package.json 声明的最小开发依赖闭包
./node_modules/.bin/esbuild --version   # 已安装 esbuild 0.28.2，可直接执行
npm run build                  # 当前为 tsc -p tsconfig.json，编译旧客户端到 ../../Content/JavaScript/VibeCore
npm test                       # jest + ts-jest，当前 3 套件 25 用例通过
```

后续任务 4.1 会将 `npm run build` 扩展为“清理 VibeCore 自有输出子树 → 旧 `tsc` 整包编译 → esbuild CJS bundle”，产出 `Content/JavaScript/VibeCore/AgentRuntime/index.js` 与显式探针 bundle；当前尚未串接该 esbuild bundle 步骤。

## 运行时开发配置说明（供 3.x / 4.x 任务使用）

- 根 `tsconfig.json` 的 `baseUrl` + `paths` 已将四个包名及子路径映射到本地 `packages/` 源码：
  - `@earendil-works/pi-agent-core` → `packages/agent/src/index.ts`，`/*` → `packages/agent/src/...`
  - `@earendil-works/pi-ai` → `packages/ai/src/index.ts`，`api/*` → `packages/ai/src/api/*.ts`，其余 `/*` → `packages/ai/src/...`（如 `models` → `src/models.ts`）
  - `@earendil-works/pi-schema` → `packages/schema/src/index.ts`，`/*` → `packages/schema/src/...`（含 `formats`）
  - `@earendil-works/pi-telemetry` → `packages/telemetry/src/index.ts`，`/*` → `packages/telemetry/src/...`（含 `render`、`testing`）
- 旧 `tsconfig.json` 保持 `rootDir: "Scripts"` 和 CJS emit，并排除 `AgentRuntime`/`AgentProbe`，避免把 `packages/` 拉入旧 `tsc` 触发 TS6059（rootDir 外文件）或 TS5097（Pi 源码内部使用 `.ts` 扩展导入）。
- 新运行时与探针源码放入 `Scripts/VibeCore/AgentRuntime/`、`Scripts/VibeCore/AgentProbe/` 后，用 `npx tsc -p tsconfig.runtime.json`（`noEmit: true`、`allowImportingTsExtensions: true`、`moduleResolution: bundler`）做类型检查；esbuild bundle 构建时用 esbuild 自身 alias 指向同一 `packages/` 路径，不依赖根 `tsc` 编译 Pi 源码。
- Jest 已通过 `tsconfig.jest.json`（`noEmit` + `allowImportingTsExtensions`）和 `moduleNameMapper` 支持测试内直接 import `@earendil-works/pi-*` 源码。运行时代码应避免依赖 Node 富全局（`fetch`/`Response`/`Headers` 等），按后续任务接入显式 Web API 适配层。

## 使用示例（阶段 A 保留的旧 API）

```typescript
import { OpenAICompatibleClient } from 'VibeCore';

const client = new OpenAICompatibleClient({
    bridge: vrllmBridge,
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '...',
    model: 'gpt-4o-mini',
});
const response = await client.complete({ messages: [{ role: 'user', content: '你好' }] });
```
