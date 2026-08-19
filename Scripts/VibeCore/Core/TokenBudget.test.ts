import { applyBudget, CharTokenEstimator, ContextBudget } from './TokenBudget';
import { ChatMessage } from './Chat';

const estimator = new CharTokenEstimator();

/** 20 个非 CJK 字符 → estimateText=5，+4 开销 = 9 tokens/条。 */
function userMessage(index: number): ChatMessage {
    return { role: 'user', content: `u${index}`.padEnd(20, 'x') };
}

describe('applyBudget', () => {
    it('trims over-budget history, keeps system first, and stays within limit', () => {
        const system: ChatMessage = { role: 'system', content: 'system prompt' };
        const users: ChatMessage[] = Array.from({ length: 200 }, (_, i) => userMessage(i));
        const messages = [system, ...users];
        const budget: ContextBudget = { maxPromptTokens: 1000, reserveForResponse: 100 };

        const result = applyBudget(messages, budget, estimator);

        // 上限 = 1000 - 100 = 900
        expect(estimator.estimateMessages(result.messages)).toBeLessThanOrEqual(900);
        expect(result.messages[0].role).toBe('system');
        expect(result.droppedCount).toBeGreaterThan(0);
        // 全部 system 消息必保留
        expect(result.messages.filter((m) => m.role === 'system')).toHaveLength(1);
    });

    it('returns messages unchanged with droppedCount 0 when within budget', () => {
        const messages: ChatMessage[] = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'hello' },
            { role: 'assistant', content: 'hi' },
        ];
        const budget: ContextBudget = { maxPromptTokens: 1000, reserveForResponse: 100 };

        const result = applyBudget(messages, budget, estimator);

        expect(result.messages).toBe(messages);
        expect(result.droppedCount).toBe(0);
    });

    it('returns only system messages without throwing when budget is below system overhead', () => {
        const system: ChatMessage = { role: 'system', content: 'system prompt' };
        const users: ChatMessage[] = Array.from({ length: 5 }, (_, i) => userMessage(i));
        const messages = [system, ...users];
        // system 单独估算 = 7 > 5
        const budget: ContextBudget = { maxPromptTokens: 5, reserveForResponse: 0 };

        const result = applyBudget(messages, budget, estimator);

        expect(result.messages).toEqual([system]);
        expect(result.droppedCount).toBeGreaterThan(0);
    });
});
