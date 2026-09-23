import { ToolDefinition } from '../Core/types';
import { AgentTool } from './types';

/**
 * 工具注册表：name → AgentTool。注册名必须唯一，重复注册抛错。
 * 只负责存取；未知工具/执行异常的处理在 AgentLoop（错误文本回传，不中断循环）。
 */
export class ToolRegistry {
    private readonly tools = new Map<string, AgentTool>();

    register(tool: AgentTool): void {
        const name = tool.definition.name;
        if (this.tools.has(name)) {
            throw new Error(`duplicate tool registration: ${name}`);
        }
        this.tools.set(name, tool);
    }

    get(name: string): AgentTool | undefined {
        return this.tools.get(name);
    }

    /** 按注册序返回工具定义列表。 */
    definitions(): ToolDefinition[] {
        return [...this.tools.values()].map((tool) => tool.definition);
    }
}