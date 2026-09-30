import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ToolCall } from '../Core/Chat';
import { LLMClient, LLMRequest, LLMResponse } from '../Core/types';
import { StoryGenerator } from './StoryGenerator';
import { Choice, ChoiceGenerator, StoryConfig, StoryTurn } from './types';
import { validateStoryConfig } from './validation';

function loadExampleConfig(): StoryConfig {
    const path = resolve(__dirname, '..', '..', '..', 'Examples', 'Stories', 'rainy-post-station.json');
    return JSON.parse(readFileSync(path, 'utf8')) as StoryConfig;
}

function storyJson(sentences: readonly string[]): string {
    return JSON.stringify({ sentences });
}

function allMessages(request: LLMRequest): string {
    return (request.messages ?? []).map((message) => message.content).join('\n');
}

function lastUser(request: LLMRequest): string {
    const messages = request.messages ?? [];
    const user = [...messages].reverse().find((message) => message.role === 'user');
    return user?.content ?? '';
}

function choiceCall(sentences: readonly string[], request: string, id = 'call_choices'): ToolCall {
    return { id, name: 'generate_choices', arguments: JSON.stringify({ sentences, request }) };
}

/**
 * 请求驱动 fake：响应由实际 messages 中的配置事实、历史与选择决定，而非调用次数。
 * 缺少关键信息时直接抛错，使映射丢失必然导致测试失败。
 */
class StoryLoopLLM implements LLMClient {
    readonly requests: LLMRequest[] = [];
    readonly seen: string[] = [];

    async complete(request: LLMRequest, _signal?: AbortSignal): Promise<LLMResponse> {
        this.requests.push(request);
        const text = allMessages(request);
        const current = lastUser(request);
        const hasToolResult = (request.messages ?? []).some((message) => message.role === 'tool');
        this.seen.push(current);
        if (current.includes('让柜台后的铜铃与湿透的信件成为悬念')) {
            if (!text.includes('雨夜驿站') || !text.includes('失踪信件')) {
                throw new Error('open turn is missing story config facts');
            }
            return { text: storyJson(['林砚推开门，雨声灌进大堂。', '柜台后的铜铃轻轻响了一声。']) };
        }
        if (current.includes('决定如何调查暗格')) {
            if (!text.includes('暗格只能用柜台下的铜钥匙打开')) {
                throw new Error('investigation turn is missing configured fact');
            }
            const sentences = ['林砚看见柜台后的暗格。', '铜钥匙应该还在驿站里。'];
            if (!hasToolResult) {
                return { text: '', toolCalls: [choiceCall(sentences, '决定如何调查暗格')] };
            }
            return { text: storyJson(sentences) };
        }
        if (current.includes('根据选择行动')) {
            if (!text.includes('inspect-counter') || !text.includes('检查柜台')) {
                throw new Error('choice consequence turn is missing the player choice id/txt');
            }
            return { text: storyJson(['林砚在柜台下摸到一道划痕。', '划痕通向米缸。']) };
        }
        if (current.includes('没有新的选择')) {
            if (!text.includes('米缸')) {
                throw new Error('no-choice turn is missing committed history');
            }
            const sentences = ['老周站在后厨门口。', '米缸里传来金属碰撞声。'];
            if (!hasToolResult) {
                return { text: '', toolCalls: [choiceCall(sentences, '是否打开米缸', 'call_second')] };
            }
            return { text: storyJson(sentences) };
        }
        throw new Error(`unexpected turn context: ${current.slice(0, 120)}`);
    }
}

class StubChoiceGenerator implements ChoiceGenerator {
    calls = 0;
    responses: readonly Choice[] = [
        { id: 'inspect-counter', txt: '检查柜台' },
        { id: 'follow-bell', txt: '跟随铜铃的声音' },
    ];

    async generate(): Promise<readonly Choice[]> {
        this.calls++;
        return this.responses;
    }
}

/** 最小调用方驱动器：选择校验、合法选项暂存、仅在成功后提交历史。 */
class StoryDriver {
    readonly history: StoryTurn[] = [];
    pending: Choice[] | null = null;

    constructor(private readonly generator: StoryGenerator, private readonly config: StoryConfig) {}

    async advance(request?: string, playerChoice?: Choice): Promise<{ output: StoryTurn; choices: Choice[] | null }> {
        if (this.pending !== null) {
            if (playerChoice === undefined) {
                throw new Error('a player choice is required before advancing');
            }
            const match = this.pending.find((item) => item.id === playerChoice.id && item.txt === playerChoice.txt);
            if (match === undefined) {
                throw new Error('player choice does not match the pending real choices');
            }
        }
        const result = await this.generator.generate({
            history: this.history,
            ...(request !== undefined ? { request } : {}),
            ...(playerChoice !== undefined ? { playerChoice } : {}),
        });
        const turn: StoryTurn = {
            request: request ?? (this.history.length === 0 ? this.config.initialRequest : this.config.continuationRequest),
            ...(playerChoice !== undefined ? { playerChoice } : {}),
            output: result.output,
            ...(result.choices !== undefined ? { choices: result.choices } : {}),
        };
        this.history.push(turn);
        this.pending = result.choices ?? null;
        return { output: turn, choices: this.pending };
    }
}

describe('configured four-turn story loop', () => {
    it('runs open -> choices -> consequence -> no-choice continuation with independent budgets', async () => {
        const config = loadExampleConfig();
        expect(() => validateStoryConfig(config)).not.toThrow();
        const llm = new StoryLoopLLM();
        const choices = new StubChoiceGenerator();
        const generator = new StoryGenerator(config, llm, choices, { maxIterations: 6 });
        const driver = new StoryDriver(generator, config);

        // 第 1 轮：开篇，模型不调用工具。
        const first = await driver.advance();
        expect(first.output.output.sentences).toHaveLength(2);
        expect(first.choices).toBeNull();
        expect(choices.calls).toBe(0);
        expect(llm.requests[0].tools?.map((tool) => tool.name)).toEqual(['generate_choices']);

        // 第 2 轮：模型调用工具一次，合法选项进入暂存。
        const second = await driver.advance('决定如何调查暗格');
        expect(second.choices).toEqual([
            { id: 'inspect-counter', txt: '检查柜台' },
            { id: 'follow-bell', txt: '跟随铜铃的声音' },
        ]);
        expect(choices.calls).toBe(1);
        expect(llm.requests.every((request) => request.tools?.some((tool) => tool.name === 'generate_choices'))).toBe(true);

        // 第 3 轮：玩家选择上一轮实际选项，后续剧情体现后果。
        const third = await driver.advance('根据选择行动', second.choices![0]);
        expect(third.output.output.sentences.join('')).toContain('划痕');
        expect(third.output.playerChoice).toEqual({ id: 'inspect-counter', txt: '检查柜台' });

        // 第 4 轮：没有新选择也能直接续写，并触发新一轮独立工具额度。
        const fourth = await driver.advance('没有新的选择，继续推进');
        expect(fourth.output.output.sentences).toHaveLength(2);
        expect(fourth.choices).not.toBeNull();
        expect(choices.calls).toBe(2);

        expect(driver.history).toHaveLength(4);
        // 请求驱动 fake 若缺配置/历史/选择会抛错，能跑到这里即证明上下文确实进入请求。
        expect(llm.seen.some((text) => text.includes('inspect-counter'))).toBe(true);
        expect(llm.requests.some((request) => allMessages(request).includes('米缸'))).toBe(true);
    });

    it('does not advance when a pending choice is omitted or invalid, and keeps history on final failure', async () => {
        const config = loadExampleConfig();
        const llm = new StoryLoopLLM();
        const choices = new StubChoiceGenerator();
        const generator = new StoryGenerator(config, llm, choices, { maxIterations: 6 });
        const driver = new StoryDriver(generator, config);

        await driver.advance();
        await driver.advance('决定如何调查暗格');
        const historyLength = driver.history.length;

        await expect(driver.advance('根据选择行动')).rejects.toThrowError(/player choice is required/);
        await expect(
            driver.advance('根据选择行动', { id: 'inspect-counter', txt: '伪造文本' }),
        ).rejects.toThrowError(/does not match/);
        expect(driver.history).toHaveLength(historyLength);

        // 暂存选项后最终失败：既有历史不变，本轮选项不展示。
        let stagedOnce = false;
        const failingChoices = new StubChoiceGenerator();
        const failingGenerator = new StoryGenerator(
            config,
            {
                complete: async (request) => {
                    const text = allMessages(request);
                    if (text.includes('决定如何调查暗格') && !stagedOnce) {
                        stagedOnce = true;
                        const sentences = ['失败前暂存。', '本轮不应提交。'];
                        return { text: '', toolCalls: [choiceCall(sentences, '会失败的选项', 'call_fail')] };
                    }
                    throw new Error('synthetic failure after staging');
                },
            },
            failingChoices,
            { maxIterations: 2, maxParseRetries: 0 },
        );
        const failingDriver = new StoryDriver(failingGenerator, config);
        const before = failingDriver.history.length;
        await expect(failingDriver.advance('决定如何调查暗格')).rejects.toThrowError(/synthetic failure/);
        expect(failingDriver.history).toHaveLength(before);
        expect(failingDriver.pending).toBeNull();
        expect(failingChoices.calls).toBe(1);
    });

    it('keeps a minimal config prefix observable: changing the opening request changes output', async () => {
        const config = loadExampleConfig();
        const changed: StoryConfig = { ...config, initialRequest: '描写林砚推门进入驿站的开篇。' };
        const seen: string[] = [];
        const llm = {
            complete: async (request: LLMRequest): Promise<LLMResponse> => {
                const text = allMessages(request);
                seen.push(text);
                expect(text).not.toContain('铜铃与湿透的信件成为悬念');
                return { text: storyJson(['改写后的开篇。', '第二句。']) };
            },
        };
        const generator = new StoryGenerator(changed, llm, new StubChoiceGenerator());

        const result = await generator.generate({ history: [] });

        expect(result.output.sentences[0]).toBe('改写后的开篇。');
        expect(seen[0]).toContain('描写林砚推门进入驿站的开篇');
    });
});











