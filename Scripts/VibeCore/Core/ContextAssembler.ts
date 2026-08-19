import { ChatMessage } from './Chat';

/**
 * 上下文组装输入。全部段可选（除 userPrompt），空段在组装时跳过。
 */
export interface AssembleParts {
    /** 系统提示词。提供时作为首条 system 消息。 */
    systemPrompt?: string;
    /**
     * Tools 段提示词。当前仅占位——不实现 function calling 协议，
     * 以 system 角色文本段承载，供未来扩展工具描述。
     */
    toolsPrompt?: string;
    /** 历史消息。原样展开，不修改角色与顺序。 */
    history?: ChatMessage[];
    /** 用户提示词。始终作为末条 user 消息。 */
    userPrompt: string;
}

/** 上下文组装器：把各部分按固定顺序组装成完整消息列表。 */
export interface ContextAssembler {
    assemble(parts: AssembleParts): ChatMessage[];
}

/**
 * 默认上下文组装器。
 *
 * 严格顺序：system（若有）→ tools 段（若有，system 角色）→ history（原样展开）→ 末条 userPrompt。
 * 空段跳过：undefined 或空数组不产生消息。
 */
export class DefaultContextAssembler implements ContextAssembler {
    assemble(parts: AssembleParts): ChatMessage[] {
        const messages: ChatMessage[] = [];

        if (parts.systemPrompt !== undefined && parts.systemPrompt !== '') {
            messages.push({ role: 'system', content: parts.systemPrompt });
        }

        if (parts.toolsPrompt !== undefined && parts.toolsPrompt !== '') {
            messages.push({ role: 'system', content: parts.toolsPrompt });
        }

        if (parts.history !== undefined && parts.history.length > 0) {
            messages.push(...parts.history);
        }

        messages.push({ role: 'user', content: parts.userPrompt });

        return messages;
    }
}