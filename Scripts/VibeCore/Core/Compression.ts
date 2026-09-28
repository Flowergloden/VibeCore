import { ChatMessage } from './Chat';
import { applyBudget, ContextBudget, TokenEstimator } from './TokenBudget';
import { groupToolChains } from './ToolChain';
import { GeneratorContext } from './types';
import { Prompts } from '../Generated/Prompts';

/**
 * 上下文压缩策略：把超出预算的消息列表裁剪/摘要为预算内的版本。
 * 所有实现约定：不得抛出异常（摘要失败必须回退而非穿透）。
 */
export interface CompressionStrategy {
    /**
     * 压缩消息列表至预算内。
     * @param messages 原始消息列表（含 system 与历史）
     * @param budget 上下文预算
     * @param estimator token 估算器
     * @param context generator 上下文（LLM 客户端 / logger / abortSignal）
     * @returns 压缩后的消息列表（实现不得抛错）
     */
    compress(
        messages: ChatMessage[],
        budget: ContextBudget,
        estimator: TokenEstimator,
        context: GeneratorContext,
    ): Promise<ChatMessage[]>;
}

/** 默认策略：直通返回原消息，不做任何压缩。 */
export class NoCompression implements CompressionStrategy {
    async compress(
        messages: ChatMessage[],
        _budget: ContextBudget,
        _estimator: TokenEstimator,
        _context: GeneratorContext,
    ): Promise<ChatMessage[]> {
        return messages;
    }
}

/** 滑动窗口策略：调用 applyBudget 裁剪超预算部分，丢弃最旧的语义。 */
export class SlidingWindowCompression implements CompressionStrategy {
    async compress(
        messages: ChatMessage[],
        budget: ContextBudget,
        estimator: TokenEstimator,
        _context: GeneratorContext,
    ): Promise<ChatMessage[]> {
        return applyBudget(messages, budget, estimator).messages;
    }
}

/**
 * 摘要策略：对最旧的约一半非 system 消息调用 LLM 生成摘要，
 * 用一条 system 摘要消息替换被压缩的旧消息；失败时静默回退滑动窗口。
 */
export class SummarizeCompression implements CompressionStrategy {
    private readonly fallback: SlidingWindowCompression;

    constructor() {
        this.fallback = new SlidingWindowCompression();
    }

    async compress(
        messages: ChatMessage[],
        budget: ContextBudget,
        estimator: TokenEstimator,
        context: GeneratorContext,
    ): Promise<ChatMessage[]> {
        // 未超限：原样返回
        if (applyBudget(messages, budget, estimator).droppedCount === 0) {
            return messages;
        }

        const systemMessages = messages.filter((m) => m.role === 'system');
        const nonSystem = messages.filter((m) => m.role !== 'system');

        // 无可压缩的历史（仅 system）：滑动窗口兜底
        if (nonSystem.length === 0) {
            return this.fallback.compress(messages, budget, estimator, context);
        }

        // 取最旧的约一半非 system 消息做摘要，切分对齐链组单元边界（不切断链组）
        const units = groupToolChains(nonSystem);
        const target = Math.ceil(nonSystem.length / 2);
        const toCompress: ChatMessage[] = [];
        const remaining: ChatMessage[] = [];
        let covered = 0;
        let splitDone = false;
        for (const unit of units) {
            if (!splitDone) {
                toCompress.push(...unit);
                covered += unit.length;
                splitDone = covered >= target;
            } else {
                remaining.push(...unit);
            }
        }

        // 摘要输入按预算 50% 封顶：超限则从最旧侧按链组单元裁剪
        const inputCap = Math.floor((budget.maxPromptTokens - budget.reserveForResponse) / 2);
        const cappedInput = applyBudget(
            toCompress,
            { maxPromptTokens: inputCap, reserveForResponse: 0 },
            estimator,
        ).messages;

        let summary: string;
        try {
            const response = await context.llmClient.complete(
                {
                    messages: [
                        { role: 'system', content: Prompts['compression'] },
                        { role: 'user', content: JSON.stringify(cappedInput) ?? '' },
                    ],
                },
                context.abortSignal,
            );
            summary = response.text;
        } catch (err) {
            // LLM 抛错：静默回退滑动窗口，不向调用方穿透
            const reason = err instanceof Error ? err.message : String(err);
            context.logger?.warn(
                `[Compression] summarization failed (${reason}), falling back to sliding window`,
            );
            return this.fallback.compress(messages, budget, estimator, context);
        }

        // 重建消息：system 原样保留 + 摘要 system 消息 + 其余非 system（保持顺序）
        const compressed: ChatMessage[] = [
            ...systemMessages,
            { role: 'system', content: `[对话摘要] ${summary}` },
            ...remaining,
        ];

        // 摘要后仍超限：再套一层滑动窗口兜底
        const applied = applyBudget(compressed, budget, estimator);
        return applied.droppedCount > 0 ? applied.messages : compressed;
    }
}
