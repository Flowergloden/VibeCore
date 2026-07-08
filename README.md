# VibeCore

VibeCore 是 VibeRPG 的纯 TypeScript 核心插件，负责抽象与大语言模型（LLM）的交互，并提供可复用的 **generator** 接口。项目代码（位于 `Content/JavaScript/` 或 `Source/VibeRPG/` 经 Puerts 桥接）通过调用这些 generator 来生成世界、任务、NPC 等内容。

## 定位

- **仅存 TS 代码**：无 C++ 模块，无 Editor 扩展，只依赖 Puerts 提供的 V8 运行时。
- **抽象层**：定义 `BaseGenerator<TInput, TOutput>`、`LLMClient` 等核心接口，不绑定具体模型。
- **项目代码调用**：业务脚本通过 `require('VibeCore/...')` 使用 generator。

## 目录结构

```
Plugins/VibeCore/
├── VibeCore.uplugin          # UE 内容插件描述
├── package.json
├── tsconfig.json
├── Scripts/VibeCore/         # TypeScript 源码
│   ├── Core/                 # 核心抽象
│   ├── Generators/           # 具体 generator 实现
│   └── index.ts              # 统一入口
└── Content/JavaScript/VibeCore/   # tsc 编译输出（被 .gitignore 忽略）
```

## 版本管理

VibeCore 通过 **Git** 独立管理，Perforce 主仓库完全忽略本目录。首次设置：

```powershell
# 在项目根执行
git clone <VibeCore-repo-url> Plugins/VibeCore
& .\Tools\Build-TypeScript.ps1
```

`Build-TypeScript.ps1` 会自动发现并编译所有 TS 项目（包括 VibeCore），把编译输出放到项目根 `Content/JavaScript/VibeCore/`，使 Puerts 的 `require` 能正确加载 VibeCore 模块。

## 编译

```powershell
cd Plugins/VibeCore
npm install
npm run build
```

编译输出到 `Content/JavaScript/VibeCore/`。

## 使用示例

```typescript
// 业务脚本
const { WorldGenerator } = require('VibeCore/Generators');
const generator = new WorldGenerator();
const result = await generator.generate(
  { theme: 'high fantasy', size: 'large' },
  { llmClient: myClient }
);
```
