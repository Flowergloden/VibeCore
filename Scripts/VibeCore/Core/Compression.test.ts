import { SummarizeCompression } from './Compression';
import { applyBudget, CharTokenEstimator, ContextBudget } from './TokenBudget';
import { ChatMessage } from './Chat';
import { GeneratorContext, LLMClient } from './types';

const estimator = new CharTokenEstimator();

/** 20 个非 CJK 字符 → 9 tokens/条。10 条 = 90 > 70 上限。 */
function userMessage(index: number): ChatMessage {
    return { role: 'user', content: `u${index}`.padEnd(20, 'x') };
}

function makeContext(llmClient: LLMClient, warn: jest.Mock = jest.fn()): GeneratorContext {
    return { llmClient, logger: { log: jest.fn(), warn, error: jest.fn() } };
}

const overBudget: ContextBudget = { maxPromptTokens: 70, reserveForResponse: 0 };

describe('SummarizeCompression', () => {
    it('summarizes the oldest half into a [对话摘要] system message and reduces count', async () => {
        const users: ChatMessage[] = Array.from({ length: 10 }, (_, i) => userMessage(i));
        const llmClient: LLMClient = {
            complete: jest.fn().mockResolvedValue({ text: 'summary text' }),
        };
        const context = makeContext(llmClient);

        const result = await new SummarizeCompression().compress(users, overBudget, estimator, context);

        expect(result[0].role).toBe('system');
        expect(result[0].content).toContain('[对话摘要]');
        expect(result.length).toBeLessThan(users.length);
        expect(llmClient.complete).toHaveBeenCalledTimes(1);
    });

    it('falls back to sliding window and warns when LLM summarization fails', async () => {
        const users: ChatMessage[] = Array.from({ length: 10 }, (_, i) => userMessage(i));
        const llmClient: LLMClient = {
            complete: jest.fn().mockRejectedValue(new Error('boom')),
        };
        const warn = jest.fn();
        const context = makeContext(llmClient, warn);

        const result = await new SummarizeCompression().compress(users, overBudget, estimator, context);

        const expected = applyBudget(users, overBudget, estimator).messages;
        expect(result).toEqual(expected);
        expect(warn).toHaveBeenCalled();
    });

    it('returns messages unchanged without calling LLM when within budget', async () => {
        const messages: ChatMessage[] = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'hello' },
        ];
        const budget: ContextBudget = { maxPromptTokens: 1000, reserveForResponse: 100 };
        const llmClient: LLMClient = { complete: jest.fn() };
        const context = makeContext(llmClient);

        const result = await new SummarizeCompression().compress(messages, budget, estimator, context);

        expect(result).toBe(messages);
        expect(llmClient.complete).not.toHaveBeenCalled();
    });

    it('aligns the oldest-half split to chain-group boundaries instead of cutting a tool-call chain', async () => {
        // u0,u1 + 链组(assistant+tool) + u2,u3,u4：按条数对半切会把链组切成两半，
        // 单元对齐后链组整体进入摘要输入
        const chain: ChatMessage[] = [
            {
                role: 'assistant',
                content: '',
                toolCalls: [{ id: 'c1', name: 'roll_dice', arguments: '{}' }],
            },
            { role: 'tool', content: 'result of c1', toolCallId: 'c1' },
        ];
        const tail = Array.from({ length: 3 }, (_, i) => userMessage(2 + i));
        const messages: ChatMessage[] = [userMessage(0), userMessage(1), ...chain, ...tail];
        const budget: ContextBudget = { maxPromptTokens: 55, reserveForResponse: 0 };
        const llmClient: LLMClient = {
            complete: jest.fn().mockResolvedValue({ text: 'summary text' }),
        };
        const context = makeContext(llmClient);

        const result = await new SummarizeCompression().compress(messages, budget, estimator, context);

        // 摘要输入中链组完整（assistant 的 toolCalls 与其 tool 应答同时出现）
        const payload = JSON.parse(
            (llmClient.complete as jest.Mock).mock.calls[0][0].messages[1].content,
        ) as ChatMessage[];
        expect(payload.some((m) => m.toolCalls !== undefined)).toBe(true);
        expect(payload.some((m) => m.role === 'tool')).toBe(true);
        // 压缩结果不得残留悬空的 tool 消息（其 assistant 已被摘要替换）
        expect(result.some((m) => m.role === 'tool')).toBe(false);
    });

    it('caps the summarization input at 50% of the budget', async () => {
        // 10 条 user 各 9 tokens：最旧一半 = 45 tokens，超过 70 预算的 50%（35），应被裁剪
        const users: ChatMessage[] = Array.from({ length: 10 }, (_, i) => userMessage(i));
        const llmClient: LLMClient = {
            complete: jest.fn().mockResolvedValue({ text: 'summary text' }),
        };
        const context = makeContext(llmClient);

        await new SummarizeCompression().compress(users, overBudget, estimator, context);

        const payload = JSON.parse(
            (llmClient.complete as jest.Mock).mock.calls[0][0].messages[1].content,
        ) as ChatMessage[];
        expect(estimator.estimateMessages(payload)).toBeLessThanOrEqual(35);
        expect(payload.length).toBeLessThan(5);
    });
});
