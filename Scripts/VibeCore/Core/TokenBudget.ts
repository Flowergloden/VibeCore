import { ChatMessage } from './Chat';
import { groupToolChains } from './ToolChain';

/** Token 估算器接口：对文本与消息列表做 token 数估算。 */
export interface TokenEstimator {
    /** 估算单段文本的 token 数。 */
    estimateText(text: string): number;
    /** 估算整组消息的 token 数（含每条消息的固定开销）。 */
    estimateMessages(messages: ChatMessage[]): number;
}

/** 上下文预算：提示词 token 上限 + 为模型响应预留的 token。 */
export interface ContextBudget {
    /** 提示词（含 system 与历史）允许的最大 token 数。 */
    maxPromptTokens: number;
    /** 为响应预留的 token 数，从 maxPromptTokens 中扣除。 */
    reserveForResponse: number;
}

/** 常用 CJK 区段：基本区、扩展 A、兼容表意文字、日文假名、韩文音节。 */
const CJK_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;

/**
 * 基于字符的启发式估算器（零依赖）：
 * CJK 字符计 1 token，其余字符每 4 个计 1 token（向上取整）。
 */
export class CharTokenEstimator implements TokenEstimator {
    estimateText(text: string): number {
        let cjkCount = 0;
        for (const ch of text) {
            if (CJK_RE.test(ch)) {
                cjkCount += 1;
            }
        }
        const nonCjkCount = text.length - cjkCount;
        return cjkCount + Math.ceil(nonCjkCount / 4);
    }

    estimateMessages(messages: ChatMessage[]): number {
        let total = 0;
        for (const m of messages) {
            total += this.estimateText(m.content) + 4;
        }
        return total;
    }
}

/**
 * 按预算裁剪消息列表：
 * - 目标上限 = maxPromptTokens - reserveForResponse；
 * - 未超限 → 原样返回（droppedCount=0）；
 * - 超限 → 保留全部 system 消息 + 最新尾部，从中间最旧的非 system 消息开始丢弃，
 *   直到估算值 <= 上限；丢弃以链组单元为最小粒度（不拆散 assistant(toolCalls)+tool 序列）；
 * - 预算极小（连 system 都超）→ 返回仅 system 消息且 droppedCount>0，不抛错。
 */
export function applyBudget(
    messages: ChatMessage[],
    budget: ContextBudget,
    estimator: TokenEstimator,
): { messages: ChatMessage[]; droppedCount: number } {
    const limit = budget.maxPromptTokens - budget.reserveForResponse;
    if (estimator.estimateMessages(messages) <= limit) {
        return { messages, droppedCount: 0 };
    }

    const systemMessages = messages.filter((m) => m.role === 'system');
    const units = groupToolChains(messages.filter((m) => m.role !== 'system'));
    const nonSystemCount = units.reduce((sum, u) => sum + u.length, 0);

    // 预算极小：连 system 都超 → 仅返回 system，不抛错
    if (estimator.estimateMessages(systemMessages) > limit) {
        return {
            messages: systemMessages,
            droppedCount: messages.length - systemMessages.length,
        };
    }

    // 保留全部 system + 最新尾部：从最旧的非 system 单元开始逐单元丢弃
    const kept: ChatMessage[] = [...systemMessages];
    let dropped = 0;
    for (let i = 0; i < units.length; i += 1) {
        const rest = units.slice(i).flat();
        const candidate = [...kept, ...rest];
        if (estimator.estimateMessages(candidate) <= limit) {
            kept.push(...rest);
            return { messages: kept, droppedCount: dropped };
        }
        dropped += units[i].length;
    }

    // 不可达兜底：system 单独不超但全量超时，循环内必有可行点
    return { messages: systemMessages, droppedCount: nonSystemCount };
}