import { ToolCall } from '../Core/Chat';
import { LLMClient, LLMRequest, LLMResponse } from '../Core/types';
import {
    Choice,
    ChoiceGenerationInput,
    ChoiceGenerator,
    StoryConfig,
    StoryTurn,
} from './types';
import { StoryGenerator } from './StoryGenerator';

function storyJson(sentences: readonly string[]): string {
    return JSON.stringify({ sentences });
}

function choiceCall(sentences: readonly string[], request: string, id = 'call_choices'): ToolCall {
    return {
        id,
        name: 'generate_choices',
        arguments: JSON.stringify({ sentences, request }),
    };
}

/** 按实际请求内容驱动的受控 LLM，而不是按调用次数播放固定答案。 */
class RequestDrivenLLM implements LLMClient {
    readonly requests: LLMRequest[] = [];

    constructor(private readonly respond: (request: LLMRequest, index: number) => LLMResponse) {}

    async complete(request: LLMRequest, _signal?: AbortSignal): Promise<LLMResponse> {
        this.requests.push(request);
        return this.respond(request, this.requests.length - 1);
    }

    lastUserContent(): string {
        const messages = this.requests[this.requests.length - 1].messages ?? [];
        const lastUser = [...messages].reverse().find((message) => message.role === 'user');
        return lastUser?.content ?? '';
    }

    allUserContents(): string {
        return (this.requests[this.requests.length - 1].messages ?? [])
            .filter((message) => message.role === 'user')
            .map((message) => message.content)
            .join('\n');
    }

    allText(): string {
        return (this.requests[this.requests.length - 1].messages ?? [])
            .map((message) => message.content)
            .join('\n');
    }
}

class RecordingChoiceGenerator implements ChoiceGenerator {
    readonly inputs: ChoiceGenerationInput[] = [];
    calls = 0;

    constructor(private readonly behavior: (input: ChoiceGenerationInput) => readonly Choice[] = (input) => [
        { id: 'inspect-counter', txt: `检查柜台：${input.request}` },
        { id: 'follow-bell', txt: '跟随铜铃的声音' },
    ]) {}

    async generate(input: ChoiceGenerationInput): Promise<readonly Choice[]> {
        this.calls++;
        this.inputs.push(input);
        return this.behavior(input);
    }
}

function baseConfig(overrides: Partial<StoryConfig> = {}): StoryConfig {
    return {
        id: 'test-story',
        systemPrompt: '你是叙事者。',
        story: {
            title: '雨夜驿站',
            premise: '送信人必须在黎明前找到失踪信件。',
            setting: '山中驿站，暴雨。',
            protagonist: '林砚',
            characters: [{ name: '老周', description: '跛脚看守。' }],
            facts: ['暗格需要铜钥匙。'],
            style: '短句。',
            constraints: ['每轮至少两句。'],
        },
        initialRequest: '描写林砚推门进入驿站的开篇。',
        continuationRequest: '延续当前场景，保持悬念。',
        ...overrides,
    };
}

describe('StoryGenerator protocol and request shape', () => {
    it('drives first turn from configured initialRequest and keeps caller history untouched', async () => {
        const history: StoryTurn[] = [];
        const llm = new RequestDrivenLLM((request) => {
            const text = request.messages?.map((m) => m.content).join('\n') ?? '';
            expect(text).toContain('雨夜驿站');
            expect(text).toContain('描写林砚推门进入驿站的开篇');
            return { text: storyJson(['林砚推开木门。', '铜铃响了一声。']) };
        });
        const choices = new RecordingChoiceGenerator();
        const generator = new StoryGenerator(baseConfig(), llm, choices);

        const result = await generator.generate({ history });

        expect(result.output.sentences).toEqual(['林砚推开木门。', '铜铃响了一声。']);
        expect(choices.calls).toBe(0);
        expect(history).toHaveLength(0);
        expect(llm.requests[0].tools?.map((tool) => tool.name)).toEqual(['generate_choices']);
        expect(llm.requests[0].toolChoice).toBe('auto');
    });

    it('prefers explicit request and carries the previous player choice with its txt', async () => {
        const previousChoices: Choice[] = [
            { id: 'inspect-counter', txt: '检查柜台' },
            { id: 'follow-bell', txt: '跟随铜铃' },
        ];
        const history: StoryTurn[] = [
            { request: '开篇', output: { sentences: ['开篇一。', '开篇二。'] }, choices: previousChoices },
        ];
        const llm = new RequestDrivenLLM((request) => {
            const text = request.messages?.map((m) => m.content).join('\n') ?? '';
            expect(text).toContain('调查柜台');
            expect(text).toContain('inspect-counter');
            expect(text).toContain('检查柜台');
            expect(text).not.toContain('延续当前场景，保持悬念');
            return { text: storyJson(['林砚贴近柜台。', '发现了暗格划痕。']) };
        });
        const generator = new StoryGenerator(baseConfig(), llm, new RecordingChoiceGenerator());

        const result = await generator.generate({
            history,
            request: '根据玩家选择，调查柜台。',
            playerChoice: { id: 'inspect-counter', txt: '检查柜台' },
        });

        expect(result.output.sentences).toEqual(['林砚贴近柜台。', '发现了暗格划痕。']);
        expect(history).toHaveLength(1);
    });

    it('uses continuationRequest when history is non-empty and no new choice exists', async () => {
        const history: StoryTurn[] = [
            { request: '开篇', output: { sentences: ['开篇一。', '开篇二。'] } },
        ];
        const llm = new RequestDrivenLLM((request) => {
            expect(request.messages?.map((m) => m.content).join('\n')).toContain('延续当前场景，保持悬念');
            return { text: storyJson(['老周抬头看了林砚一眼。', '灶膛里还有余火。']) };
        });
        const generator = new StoryGenerator(baseConfig(), llm, new RecordingChoiceGenerator());

        await generator.generate({ history });

        expect(llm.lastUserContent()).toContain('延续当前场景，保持悬念');
    });

    it('accepts both output modes and sends the expected response format', async () => {
        for (const outputMode of ['json_schema', 'json_object'] as const) {
            const llm = new RequestDrivenLLM((request) => {
                if (outputMode === 'json_schema') {
                    expect(request.responseJsonSchema?.name).toBe('story_output');
                    expect(request.responseFormat).toBeUndefined();
                } else {
                    expect(request.responseFormat?.type).toBe('json_object');
                }
                return { text: storyJson(['雨声压住了呼吸。', '灯焰晃了一下。']) };
            });
            const generator = new StoryGenerator(baseConfig(), llm, new RecordingChoiceGenerator());

            const result = await generator.generate({ history: [] }, { outputMode });

            expect(result.output.sentences).toEqual(['雨声压住了呼吸。', '灯焰晃了一下。']);
        }
    });

    it('rejects protocol field overrides before sending any request', async () => {
        const llm = new RequestDrivenLLM(() => ({ text: storyJson(['不该发出。']) }));
        const generator = new StoryGenerator(baseConfig(), llm, new RecordingChoiceGenerator());

        await expect(
            generator.generate({ history: [] }, { params: { responseFormat: 'json_object' } } as never),
        ).rejects.toThrowError(/responseFormat/);
        await expect(
            generator.generate({ history: [] }, { extraBody: {} } as never),
        ).rejects.toThrowError(/extraBody/);
        expect(llm.requests).toHaveLength(0);
    });

    it('rejects configuration errors before sending any request', async () => {
        const llm = new RequestDrivenLLM(() => ({ text: storyJson(['不该发出。']) }));
        expect(() => new StoryGenerator(baseConfig({ initialRequest: '   ' }), llm, new RecordingChoiceGenerator()))
            .toThrowError(/initialRequest/);
        expect(() => new StoryGenerator(baseConfig(), llm, undefined as unknown as ChoiceGenerator))
            .toThrowError(/ChoiceGenerator/);
        expect(llm.requests).toHaveLength(0);
    });
});

describe('StoryGenerator JSON validation', () => {
    it('feeds structural errors back and converges with the retry limit', async () => {
        const llm = new RequestDrivenLLM((_request, index) => {
            if (index === 0) {
                return { text: JSON.stringify({ sentences: ['好的。', '   '] }) };
            }
            return { text: storyJson(['重新写好。', '第二句。']) };
        });
        const generator = new StoryGenerator(baseConfig(), llm, new RecordingChoiceGenerator(), { maxParseRetries: 2 });

        const result = await generator.generate({ history: [] });

        expect(result.output.sentences).toEqual(['重新写好。', '第二句。']);
        expect(result.iterations).toBe(2);
        expect(llm.requests).toHaveLength(2);
        expect(llm.lastUserContent()).toContain('输出解析失败');
    });

    it('rejects extra fields, empty arrays, non-string entries and malformed JSON', async () => {
        const badOutputs = [
            JSON.stringify({ sentences: ['a'], extra: 1 }),
            JSON.stringify({ sentences: [] }),
            JSON.stringify({ sentences: [1] }),
            'not json',
        ];
        for (const bad of badOutputs) {
            const llm = new RequestDrivenLLM(() => ({ text: bad }));
            const generator = new StoryGenerator(baseConfig(), llm, new RecordingChoiceGenerator(), {
                maxParseRetries: 1,
            });
            await expect(generator.generate({ history: [] })).rejects.toThrowError(/parse failed|JSON|sentences/);
        }
    });

    it('accepts equivalent JSON escaping but keeps decoded sentence content', async () => {
        const llm = new RequestDrivenLLM(() => ({
            text: '{"sentences":["\u4f60\u597d\u3002","\u7b2c\u4e8c\u53e5\u3002"]}',
        }));
        const generator = new StoryGenerator(baseConfig(), llm, new RecordingChoiceGenerator());

        const result = await generator.generate({ history: [] });

        expect(result.output.sentences).toEqual(['你好。', '第二句。']);
    });
});

describe('StoryGenerator choices side effects', () => {
    it('executes the choice interface once across repeated calls and restores the budget next turn', async () => {
        const sentences = ['林砚看见柜台。', '铜铃无风自动。'];
        const llm = new RequestDrivenLLM((_request, index) => {
            if (index === 0) {
                return {
                    text: '',
                    toolCalls: [
                        choiceCall(sentences, '决定如何调查', 'call_1'),
                        choiceCall(sentences, '再生成一次', 'call_2'),
                    ],
                };
            }
            if (index === 1) {
                return { text: storyJson(['第一句被改写。', '铜铃无风自动。']) };
            }
            if (index === 2) {
                return { text: 'not json' };
            }
            return { text: storyJson(sentences) };
        });
        const choices = new RecordingChoiceGenerator();
        const generator = new StoryGenerator(baseConfig(), llm, choices, { maxParseRetries: 2, maxIterations: 8 });

        const result = await generator.generate({ history: [] });

        expect(result.output.sentences).toEqual(sentences);
        expect(result.choices).toEqual([
            { id: 'inspect-counter', txt: '检查柜台：决定如何调查' },
            { id: 'follow-bell', txt: '跟随铜铃的声音' },
        ]);
        expect(choices.calls).toBe(1);

        const nextTurnLlm = new RequestDrivenLLM((_request, index) => {
            if (index === 0) {
                return { text: '', toolCalls: [choiceCall(sentences, '下一轮的决策点', 'call_next')] };
            }
            return { text: storyJson(sentences) };
        });
        const nextTurn = await new StoryGenerator(baseConfig(), nextTurnLlm, choices).generate({ history: [] });
        expect(choices.calls).toBe(2);
        expect(nextTurn.output.sentences).toEqual(sentences);
    });

    it('keeps the budget consumed when the choice interface throws', async () => {
        const sentences = ['林砚握住铜钥匙。', '雨声忽然停了。'];
        const llm = new RequestDrivenLLM((_request, index) => {
            if (index === 0) {
                return { text: '', toolCalls: [choiceCall(sentences, '如何开门', 'call_1')] };
            }
            if (index === 1) {
                return { text: '', toolCalls: [choiceCall(sentences, '再次尝试', 'call_2')] };
            }
            return { text: storyJson(sentences) };
        });
        const failing = new RecordingChoiceGenerator(() => {
            throw new Error('choice backend down');
        });
        const generator = new StoryGenerator(baseConfig(), llm, failing, { maxIterations: 6 });

        const result = await generator.generate({ history: [] });

        expect(result.output.sentences).toEqual(sentences);
        expect(failing.calls).toBe(1);
        expect(result.choices).toBeUndefined();
        const toolMessages = llm.requests[1].messages?.filter((message) => message.role === 'tool') ?? [];
        expect(toolMessages.some((message) => message.content.includes('choice backend down'))).toBe(true);
        expect(toolMessages.some((message) => message.content.includes('already executed'))).toBe(true);
    });

    it('allows the model to skip the tool and complete with zero executions', async () => {
        const llm = new RequestDrivenLLM(() => ({ text: storyJson(['客栈里只有雨声。', '林砚把信按在胸口。']) }));
        const choices = new RecordingChoiceGenerator();
        const generator = new StoryGenerator(baseConfig(), llm, choices);

        const result = await generator.generate({ history: [] });

        expect(result.output.sentences).toHaveLength(2);
        expect(result.choices).toBeUndefined();
        expect(choices.calls).toBe(0);
    });

    it('rejects choice results that are not at least two unique non-empty id/txt items', async () => {
        const sentences = ['林砚停下脚步。', '走廊尽头有光。'];
        const llm = new RequestDrivenLLM((_request, index) => {
            if (index === 0) {
                return { text: '', toolCalls: [choiceCall(sentences, '如何继续', 'call_1')] };
            }
            return { text: storyJson(sentences) };
        });
        const invalid = new RecordingChoiceGenerator(() => [{ id: 'only', txt: '唯一选项' }]);
        const generator = new StoryGenerator(baseConfig(), llm, invalid, { maxIterations: 4 });

        const result = await generator.generate({ history: [] });

        expect(result.choices).toBeUndefined();
        expect(invalid.calls).toBe(1);
        const toolMessage = llm.requests[1].messages?.find((message) => message.role === 'tool');
        expect(toolMessage?.content).toContain('at least 2');
    });

    it('passes trusted story, history and request context to the choice generator', async () => {
        const history: StoryTurn[] = [
            {
                request: '开篇',
                output: { sentences: ['一。', '二。'] },
                choices: [{ id: 'inspect-counter', txt: '检查柜台' }, { id: 'follow-bell', txt: '跟随铜铃' }],
            },
        ];
        const sentences = ['林砚看见暗格。', '钥匙插了进去。'];
        const llm = new RequestDrivenLLM((_request, index) => {
            if (index === 0) {
                return { text: '', toolCalls: [choiceCall(sentences, '是否打开暗格', 'call_1')] };
            }
            return { text: storyJson(sentences) };
        });
        const choices = new RecordingChoiceGenerator();
        const generator = new StoryGenerator(baseConfig(), llm, choices, { maxIterations: 4 });

        await generator.generate({
            history,
            request: '调查柜台',
            playerChoice: { id: 'inspect-counter', txt: '检查柜台' },
        });

        expect(choices.calls).toBe(1);
        const received = choices.inputs[0];
        expect(received.story.title).toBe('雨夜驿站');
        expect(received.history).toBe(history);
        expect(received.playerChoice).toEqual({ id: 'inspect-counter', txt: '检查柜台' });
        expect(received.turnRequest).toBe('调查柜台');
        expect(received.sentences).toEqual(sentences);
        expect(received.request).toBe('是否打开暗格');
    });
});





