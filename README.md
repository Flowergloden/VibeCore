# VibeCore

VibeCore 是 VibeRPG 的最小化纯 TypeScript LLM 客户端插件，提供 OpenAI 兼容的聊天补全与工具调用支持。业务脚本（位于 `Content/JavaScript/` 经 Puerts 桥接运行）通过 `OpenAICompatibleClient` 经 C++ 桥（`VRLLMBridge`，对应 `UVRLLMSubsystem`）发起 LLM 请求。

## 定位

- **仅存 TS 代码**：无 C++ 模块，无 Editor 扩展，只依赖 Puerts 提供的 V8 运行时和 C++ 侧 `VRLLMBridge`。
- **最小客户端闭包**：仅包含 `LLMClient` 接口、`OpenAICompatibleClient` 实现、OpenAI wire 序列化/解析纯函数与消息/工具类型（`ChatMessage`、`ToolCall`、`ToolDefinition`、`AgentTool` 等）。
- **项目代码调用**：业务脚本通过 `import { OpenAICompatibleClient } from 'VibeCore'` 或 `require('VibeCore')` 使用。

## 目录结构

```
Plugins/VibeCore/
├── VibeCore.uplugin          # UE 内容插件描述
├── package.json
├── tsconfig.json
└── Scripts/VibeCore/         # TypeScript 源码
    ├── Core/                 # Chat、types、OpenAIWire、OpenAICompatibleClient
    └── index.ts              # 统一入口（导出 Core）
```

编译产物输出到项目根 `Content/JavaScript/VibeCore/`（不纳入本 Git 仓库）。

## 版本管理

VibeCore 通过 **Git** 独立管理，Perforce 主仓库完全忽略本目录。首次设置：

```powershell
# 在项目根执行
git clone <VibeCore-repo-url> Plugins/VibeCore
& .\Tools\Build-TypeScript.ps1
```

`Build-TypeScript.ps1` 按 `Tools/Build-TypeScript.config.json` 中的 `order`（`VibeCore` 先于 `Demo`）编译 TS 项目，把编译输出放到项目根 `Content/JavaScript/VibeCore/`，使 Puerts 的 `require` 能正确加载 VibeCore 模块。

## 编译与测试

```powershell
cd Plugins/VibeCore
npm install
npm run build
npm test
```

编译输出到项目根 `Content/JavaScript/VibeCore/`（`*.test.ts` 已被 tsconfig 排除，不产出到 UFS）；`npm test` 使用 Jest + ts-jest 运行 `Scripts` 下的 3 个测试套件（25 个用例）。

## 使用示例

```typescript
import { OpenAICompatibleClient } from 'VibeCore';

const client = new OpenAICompatibleClient({
    bridge: vrllmBridge, // C++ UVRLLMSubsystem 暴露的桥对象
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '...',
    model: 'gpt-4o-mini',
});
const response = await client.complete({ messages: [{ role: 'user', content: '你好' }] });
```
