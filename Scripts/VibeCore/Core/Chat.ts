/** 消息角色。tool 槽位当前仅占位，不实现 function calling 协议。 */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

/** 对话消息。name 为可选字段，仅 tool 消息携带调用名。 */
export interface ChatMessage {
    role: ChatRole;
    content: string;
    name?: string;
}

/** 转成 OpenAI wire 形状 `{role, content, name?}`——name 仅在提供时包含。 */
export function toWireMessage(m: ChatMessage): Record<string, unknown> {
    const wire: Record<string, unknown> = {
        role: m.role,
        content: m.content,
    };
    if (m.name !== undefined) {
        wire.name = m.name;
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
