/** 消息角色。 */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

/** 工具调用（camelCase）；arguments 为 JSON 字符串，对应 OpenAI function.arguments 线格式。 */
export interface ToolCall {
    id: string;
    name: string;
    arguments: string;
}

/** 对话消息。name 为可选字段，仅 tool 消息携带调用名。 */
export interface ChatMessage {
    role: ChatRole;
    content: string;
    name?: string;
    /** assistant 消息携带的工具调用列表（可选，不影响纯文本消息的构造与序列化）。 */
    toolCalls?: ToolCall[];
    /** tool 消息回指所应答的调用 id。 */
    toolCallId?: string;
}

/**
 * 转成 OpenAI wire 形状。纯文本消息输出 `{role, content, name?}`，与扩展前完全一致；
 * assistant 携带 toolCalls 时追加 OpenAI `tool_calls` 数组
 * （每项 `{id, type: 'function', function: {name, arguments}}`）；
 * tool 消息携带 toolCallId 时追加 `tool_call_id`。
 */
export function toWireMessage(m: ChatMessage): Record<string, unknown> {
    const wire: Record<string, unknown> = {
        role: m.role,
        content: m.content,
    };
    if (m.name !== undefined) {
        wire.name = m.name;
    }
    if (m.toolCalls !== undefined && m.toolCalls.length > 0) {
        wire.tool_calls = m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
                name: tc.name,
                arguments: tc.arguments,
            },
        }));
    }
    if (m.toolCallId !== undefined) {
        wire.tool_call_id = m.toolCallId;
    }
    return wire;
}

/** 批量转 wire 形状。 */
export function toWireMessages(messages: ChatMessage[]): Record<string, unknown>[] {
    return messages.map(toWireMessage);
}

/**
 * 把任意可序列化历史条目转成交替的 user/assistant 消息对：
 * 奇数项为 user、偶数项为 assistant，content 用 `JSON.stringify`；
 * 无法序列化的条目（如 undefined/函数）跳过。
 */
export function fromHistory(items: unknown[]): ChatMessage[] {
    const result: ChatMessage[] = [];
    for (const item of items) {
        let content: string;
        try {
            content = JSON.stringify(item);
        } catch {
            // 循环引用等不可序列化条目：跳过
            continue;
        }
        if (content === undefined) {
            continue;
        }
        const role: ChatRole = result.length % 2 === 0 ? 'user' : 'assistant';
        result.push({ role, content });
    }
    return result;
}