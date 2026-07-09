# VibeCore 插件知识库

**位置:** `Plugins/VibeCore/`
**类型:** 纯 TypeScript 内容插件（无 C++ 模块）
**版本:** 0.1.0 Beta
**管理:** Git 独立仓库（Perforce 主仓库忽略）

## OVERVIEW

VibeCore 是 VibeRPG 自有的 LLM-driven content generator 抽象层。它只含 TS 代码，通过 `BaseGenerator<TInput, TOutput>` 接口和具体生成器（如 `WorldGenerator`）封装大模型调用，供 Puerts V8 运行时中的业务脚本 `require` 使用。

## STRUCTURE

```
Plugins/VibeCore/
├── VibeCore.uplugin          # 内容插件描述：Modules=[]，CanContainContent=true
├── package.json              # npm 元数据，private，typescript ^5.9.3
├── tsconfig.json             # target ES2020/CommonJS/strict 全开
├── README.md                 # 使用说明
├── .git/ .gitignore          # 独立 Git 仓库
└── Scripts/VibeCore/         # TypeScript 源码
    ├── index.ts              # 统一 barrel re-export
    ├── Core/                 # 核心抽象
    │   ├── index.ts
    │   ├── Generator.ts      # Generator<T> 接口 + BaseGenerator 抽象类
    │   └── types.ts        # LLMRequest/LLMResponse/LLMClient/GeneratorContext
    └── Generators/           # 具体生成器实现
        ├── index.ts
        └── WorldGenerator.ts # 世界生成器（LLM JSON 解析 + fallback）
```

## WHERE TO LOOK

| 任务 | 位置 | 说明 |
|---|---|---|
| 新增 generator | `Scripts/VibeCore/Generators/` | 继承 `BaseGenerator<TInput, TOutput>` |
| 新增 LLM 适配器 | `Scripts/VibeCore/Core/types.ts` | 实现 `LLMClient` 接口 |
| 调整编译输出 | `tsconfig.json` | `outDir: ../../Content/JavaScript`, `rootDir: Scripts` |
| 统一入口 | `Scripts/VibeCore/index.ts` | barrel re-export |
| 构建 | `Tools/Build-TypeScript.ps1` | 通用 TS 编译管线自动发现并编译所有 TS 项目 |
| 业务调用 | `Content/JavaScript/VibeCore/Entry.js` | `UVRGameInstance::OnStart` 加载入口后 `require('VibeCore/Generators')` |

## CONVENTIONS

- **模块输出：** `tsconfig.json` 输出 `CommonJS` 到 `Content/JavaScript/VibeCore/`，保留 `.d.ts` 与 source map。
- **通用管线约定：** VibeCore 是通用 TS 编译管线 `Tools/Build-TypeScript.ps1` 自动发现的项目之一；新插件或 Source 模块只需按同样约定放置 `tsconfig.json` + `package.json` 即可加入统一构建。
- **严格模式：** `strict`、`noImplicitAny`、`noImplicitReturns`、`noUnusedLocals`、`noUnusedParameters` 全开。
- **Barrel 模式：** `index.ts` 集中 re-export 子目录，业务脚本按 `require('VibeCore/Generators')` 引用。
- **Generator 模式：** 所有生成器继承 `BaseGenerator<TInput, TOutput>`，通过 `GeneratorContext` 注入 `llmClient`/`logger`/`abortSignal`。
- **版本控制：** 本目录由 Git 独立管理，`.p4ignore` 已排除，不要向 Perforce 主仓库提交。

## ANTI-PATTERNS

- **不要手动编辑 `Content/JavaScript/VibeCore/` 下的编译产物。** 改 `Plugins/VibeCore/Scripts/` 后运行 `Tools/Build-TypeScript.ps1`（或 `npm run build`）重新编译。
- **不要把 `node_modules/` 提交到 VibeCore 仓库。** 已在 `.gitignore` 中忽略。
- **不要把 VibeCore 的 Git 变更混入 Perforce 主仓库。** `.p4ignore` 已排除本目录，保持边界。
- **不要在 generator 中直接依赖具体 LLM 实现。** 通过 `GeneratorContext.llmClient` 注入，保持可替换。
- **不要把生成器逻辑写进 `Plugins/Puerts/`。** 业务 generator 应放在本目录或 `Source/VibeRPG/`（C++ 侧）。

## UNIQUE STYLES

- **纯 TS 内容插件：** `VibeCore.uplugin` 的 `Modules` 数组为空，UE 只在 Content 层面加载它，不编译 C++。
- **独立 Git 仓库：** 与主项目的 Perforce 工作流隔离，可独立版本化。
- **LLM 抽象层：** 项目内唯一系统化的 `LLMClient`/`BaseGenerator` 框架，用于世界、任务、NPC 等内容生成。

## COMMANDS

```powershell
# 构建 VibeCore（通用管线，会同时构建其他 TS 项目）
.\Tools\Build-TypeScript.ps1

# 或进入目录手动构建
cd Plugins/VibeCore
npm install
npm run build
```

## NOTES

- `VibeCore` 尚处于 Beta（`VibeCore.uplugin:14`）。
- 调用 `WorldGenerator` 时检查 `regions` 是否为空，JSON 解析失败会静默 fallback。
- 新增 generator 后在 `Scripts/VibeCore/Generators/index.ts` 导出，业务脚本按 `require('VibeCore/Generators')` 或 `require('VibeCore/Core')` 使用。
