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
});
