import { ToolCall } from '../Core/Chat';
import { FetchLLMClient } from '../Core/FetchLLMClient';
import { SlidingWindowCompression } from '../Core/Compression';
import { CharTokenEstimator } from '../Core/TokenBudget';
import { LLMClient, LLMRequest, LLMResponse, LLMUsage } from '../Core/types';
import { AgentLoop } from './AgentLoop';
import { ToolRegistry } from './ToolRegistry';
import { AgentTool, ContextBudgetError, MaxIterationsError, OutputParseError } from './types';

interface ScriptStep {
    text?: string;
    toolCalls?: ToolCall[];
    usage?: LLMUsage;
}

/** 脚本化 LLMClient：按序返回预设响应；脚本用尽后重复最后一步。记录每次请求。 */
class ScriptedLLMClient implements LLMClient {
    readonly requests: LLMRequest[] = [];

    constructor(private readonly script: ScriptStep[]) {}

    async complete(request: LLMRequest, _signal?: AbortSignal): Promise<LLMResponse> {
        this.requests.push(request);
        const step = this.script[Math.min(this.requests.length - 1, this.script.length - 1)];
        return { text: step.text ?? '', toolCalls: step.toolCalls, usage: step.usage };
    }
}

function diceTool(execute?: (argsJson: string) => string): AgentTool {
    return {
        definition: {
            name: 'roll_dice',
            description: '掷骰子',
            parameters: { type: 'object', properties: { faces: { type: 'number' } } },
        },
        execute: execute ?? (() => '4'),
    };
}

function diceRegistry(execute?: (argsJson: string) => string): ToolRegistry {
    const registry = new ToolRegistry();
    registry.register(diceTool(execute));
    return registry;
}

const DICE_CALL: ToolCall = { id: 'call_1', name: 'roll_dice', arguments: '{"faces":6}' };

describe('AgentLoop', () => {
    it('executes a single tool round then converges to the final text', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: '掷出了 4' }]);
        let receivedArgs = '';
        const registry = diceRegistry((argsJson) => {
            receivedArgs = argsJson;
            return '4';
        });
        const loop = new AgentLoop(client, registry);

        const result = await loop.run('掷个骰子');

        expect(result.output).toBe('掷出了 4');
        expect(result.iterations).toBe(2);
        expect(receivedArgs).toBe('{"faces":6}');
        expect(client.requests).toHaveLength(2);
        // 首次请求携带工具定义。
        expect(client.requests[0].tools?.map((t) => t.name)).toEqual(['roll_dice']);
        // 第二次请求携带完整消息历史：user → assistant(tool_calls) → tool 结果。
        const history = client.requests[1].messages ?? [];
        expect(history[0]).toEqual({ role: 'user', content: '掷个骰子' });
        expect(history[1]).toEqual({ role: 'assistant', content: '', toolCalls: [DICE_CALL] });
        expect(history[2]).toEqual({ role: 'tool', toolCallId: 'call_1', name: 'roll_dice', content: '4' });
    });

    it('converges immediately when the first response is plain text', async () => {
        const client = new ScriptedLLMClient([{ text: '直接答复' }]);
        const loop = new AgentLoop(client, new ToolRegistry(), { systemPrompt: '系统提示' });

        const result = await loop.run('问句');

        expect(result.output).toBe('直接答复');
        expect(result.iterations).toBe(1);
        expect(client.requests).toHaveLength(1);
        expect(client.requests[0].messages?.[0]).toEqual({ role: 'system', content: '系统提示' });
        expect(client.requests[0].messages?.[1]).toEqual({ role: 'user', content: '问句' });
    });

    it('executes multiple tool calls of one response in order', async () => {
        const order: string[] = [];
        const client = new ScriptedLLMClient([
            {
                toolCalls: [
                    { id: 'call_a', name: 'tool_a', arguments: '{}' },
                    { id: 'call_b', name: 'tool_b', arguments: '{}' },
                ],
            },
            { text: 'done' },
        ]);
        const registry = new ToolRegistry();
        registry.register({
            definition: { name: 'tool_a', description: 'a', parameters: { type: 'object' } },
            execute: () => {
                order.push('a');
                return 'A-result';
            },
        });
        registry.register({
            definition: { name: 'tool_b', description: 'b', parameters: { type: 'object' } },
            execute: () => {
                order.push('b');
                return 'B-result';
            },
        });

        const result = await new AgentLoop(client, registry).run('goal');

        expect(result.output).toBe('done');
        expect(order).toEqual(['a', 'b']);
        const history = client.requests[1].messages ?? [];
        const idxA = history.findIndex((m) => m.toolCallId === 'call_a');
        const idxB = history.findIndex((m) => m.toolCallId === 'call_b');
        expect(idxA).toBeGreaterThanOrEqual(0);
        expect(idxA).toBeLessThan(idxB);
    });

    it('feeds back an error message for unknown tools and keeps looping', async () => {
        const client = new ScriptedLLMClient([
            { toolCalls: [{ id: 'c1', name: 'unknown_tool', arguments: '{}' }] },
            { text: '已处理' },
        ]);
        const loop = new AgentLoop(client, new ToolRegistry());

        const result = await loop.run('goal');

        expect(result.output).toBe('已处理');
        const history = client.requests[1].messages ?? [];
        const toolMsg = history.find((m) => m.role === 'tool');
        expect(toolMsg?.toolCallId).toBe('c1');
        expect(toolMsg?.content).toContain('unknown_tool');
        expect(toolMsg?.content).toContain('error');
    });

    it('feeds back the exception message when a tool throws', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: '改天再掷' }]);
        const loop = new AgentLoop(client, diceRegistry(() => {
            throw new Error('dice exploded');
        }));

        const result = await loop.run('掷骰子');

        expect(result.output).toBe('改天再掷');
        const history = client.requests[1].messages ?? [];
        expect(history.find((m) => m.role === 'tool')?.content).toBe('error: dice exploded');
    });

    it('throws MaxIterationsError after maxIterations tool responses without a new request', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }]); // 永远 toolCalls
        const loop = new AgentLoop(client, diceRegistry(), { maxIterations: 3 });

        let caught: unknown;
        try {
            await loop.run('goal');
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(MaxIterationsError);
        expect((caught as MaxIterationsError).iterations).toBe(3);
        expect((caught as Error).message).toContain('3');
        expect(client.requests).toHaveLength(3);
    });

    it('rejects with an abort error when the caller aborts mid-loop', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }]);
        const controller = new AbortController();
        const loop = new AgentLoop(client, diceRegistry(() => {
            controller.abort(); // 工具执行期间调用方中止
            return '4';
        }), {}, { signal: controller.signal });

        await expect(loop.run('goal')).rejects.toMatchObject({ message: 'aborted', retryable: false });
        expect(client.requests).toHaveLength(1); // 中止后不再发起新请求
    });

    it('rejects before the first request when the signal is already aborted', async () => {
        const client = new ScriptedLLMClient([{ text: 'x' }]);
        const controller = new AbortController();
        controller.abort();
        const loop = new AgentLoop(client, new ToolRegistry(), {}, { signal: controller.signal });

        await expect(loop.run('goal')).rejects.toMatchObject({ message: 'aborted' });
        expect(client.requests).toHaveLength(0);
    });

    it('behaves identically with a fetch-based client and a scripted mock (transport swap)', async () => {
        const toolStep = {
            choices: [
                {
                    message: {
                        content: null,
                        tool_calls: [
                            { id: 'call_1', type: 'function', function: { name: 'roll_dice', arguments: '{"faces":6}' } },
                        ],
                    },
                },
            ],
        };
        const textStep = { choices: [{ message: { content: '掷出了 4' } }] };
        const fetchCalls: string[] = [];
        const fetchImpl = (async (url: string, init?: RequestInit) => {
            fetchCalls.push(JSON.stringify({ url, body: init?.body }));
            const body = fetchCalls.length === 1 ? toolStep : textStep;
            return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response;
        }) as typeof fetch;
        const fetchClient = new FetchLLMClient({
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'k',
            model: 'm',
            fetchImpl,
        });
        const scriptedClient = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: '掷出了 4' }]);

        const runWith = async (llmClient: LLMClient): Promise<string> => {
            const result = await new AgentLoop(llmClient, diceRegistry()).run('掷个骰子');
            return result.output;
        };

        const fromFetch = await runWith(fetchClient);
        const fromScripted = await runWith(scriptedClient);

        expect(fromFetch).toBe('掷出了 4');
        expect(fromScripted).toBe('掷出了 4');
        expect(fetchCalls).toHaveLength(2);
        expect(scriptedClient.requests).toHaveLength(2);
    });
});

describe('typed input/output signatures', () => {
    it('maps a non-string input through JSON.stringify into the first user message by default', async () => {
        const client = new ScriptedLLMClient([{ text: 'ok' }]);
        const loop = new AgentLoop<{ npcId: string }, string>(client);

        await loop.run({ npcId: 'n1' });

        expect(client.requests[0].messages?.[0]).toEqual({ role: 'user', content: '{"npcId":"n1"}' });
    });

    it('lets a subclass map structured input into context parts via buildParts', async () => {
        class NpcAgent extends AgentLoop<{ npcId: string; favor: number }, string> {
            protected buildParts(input: { npcId: string; favor: number }) {
                return {
                    history: [{ role: 'user' as const, content: `npc=${input.npcId}` }],
                    userPrompt: `favor=${input.favor}`,
                };
            }
        }
        const client = new ScriptedLLMClient([{ text: '你好' }]);

        const result = await new NpcAgent(client).run({ npcId: 'n1', favor: 3 });

        expect(result.output).toBe('你好');
        expect(client.requests[0].messages).toEqual([
            { role: 'user', content: 'npc=n1' },
            { role: 'user', content: 'favor=3' },
        ]);
    });

    it('throws a clear error when structured output is configured but parseOutput is not overridden', async () => {
        class BrokenJsonAgent extends AgentLoop<string, { hp: number }> {}
        const client = new ScriptedLLMClient([{ text: '{"hp":1}' }]);
        const loop = new BrokenJsonAgent(client, undefined, {
            responseJsonSchema: { name: 'stat', schema: { type: 'object' } },
        });

        await expect(loop.run('goal')).rejects.toThrowError(/parseOutput/);
    });
});

describe('output parse retry', () => {
    /** 解析数字文本的 agent：非数字抛错。 */
    class NumberAgent extends AgentLoop<string, number> {
        protected parseOutput(text: string): number {
            const n = Number(text);
            if (Number.isNaN(n)) {
                throw new Error(`not a number: ${text}`);
            }
            return n;
        }
    }

    it('feeds the parse error back as a user message and converges on retry', async () => {
        const client = new ScriptedLLMClient([{ text: 'abc' }, { text: '42' }]);

        const result = await new NumberAgent(client).run('give me a number');

        expect(result.output).toBe(42);
        expect(result.iterations).toBe(2); // 回喂产生的请求计入迭代
        const history = client.requests[1].messages ?? [];
        const feedback = history[history.length - 1];
        expect(feedback.role).toBe('user');
        expect(feedback.content).toContain('输出解析失败');
        expect(feedback.content).toContain('not a number: abc');
    });

    it('throws OutputParseError with the original errors after maxParseRetries', async () => {
        const client = new ScriptedLLMClient([{ text: 'abc' }]); // 永远解析失败
        const loop = new NumberAgent(client, undefined, { maxParseRetries: 2 });

        let caught: unknown;
        try {
            await loop.run('goal');
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(OutputParseError);
        expect((caught as OutputParseError).errors).toHaveLength(3); // 初次 + 2 次回喂
        expect((caught as Error).message).toContain('not a number: abc');
        expect(client.requests).toHaveLength(3);
    });
});

describe('request params config and overrides', () => {
    it('carries configured params and toolChoice on every iteration request', async () => {
        const client = new ScriptedLLMClient([
            { toolCalls: [DICE_CALL] },
            { toolCalls: [{ id: 'c2', name: 'roll_dice', arguments: '{}' }] },
            { text: 'done' },
        ]);
        const loop = new AgentLoop(client, diceRegistry(), {
            params: { temperature: 0.2 },
            toolChoice: 'auto',
        });

        await loop.run('goal');

        expect(client.requests).toHaveLength(3);
        for (const req of client.requests) {
            expect(req.temperature).toBe(0.2);
            expect(req.toolChoice).toBe('auto');
        }
    });

    it('prefers run-level overrides over configured params for the whole run', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: 'done' }]);
        const loop = new AgentLoop(client, diceRegistry(), { params: { temperature: 0.2 } });

        await loop.run('goal', { temperature: 0.9 });

        for (const req of client.requests) {
            expect(req.temperature).toBe(0.9);
        }
    });

    it('omits unconfigured params and extension fields from the request', async () => {
        const client = new ScriptedLLMClient([{ text: 'ok' }]);
        const loop = new AgentLoop(client, diceRegistry(), {});

        await loop.run('goal');

        const req = client.requests[0];
        for (const key of ['temperature', 'topP', 'maxTokens', 'stopSequences', 'toolChoice', 'extraBody', 'responseJsonSchema']) {
            expect(Object.prototype.hasOwnProperty.call(req, key)).toBe(false);
        }
    });
});

describe('context budget defense', () => {
    const estimator = new CharTokenEstimator();

    it('compresses over-budget history before sending the request', async () => {
        // 工具结果 500 字符（≈129 tokens）：第二轮请求前历史 ≈141 tokens > 上限 100
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: 'done' }]);
        const loop = new AgentLoop(client, diceRegistry(() => 'x'.repeat(500)), {
            budget: { maxPromptTokens: 100, reserveForResponse: 0 },
            compression: new SlidingWindowCompression(),
        });

        const result = await loop.run('goal');

        expect(result.output).toBe('done');
        const sent = client.requests[1].messages ?? [];
        expect(estimator.estimateMessages(sent)).toBeLessThanOrEqual(100);
        expect(sent.length).toBeLessThan(3);
    });

    it('never sends a split tool-call chain when the drop boundary crosses one', async () => {
        // 上限 30：user(8) + 链组(4+29) = 41 超限；逐条丢弃会留下孤立 tool 消息，
        // 单元粒度丢弃整条链组
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: 'done' }]);
        const loop = new AgentLoop(client, diceRegistry(() => 'x'.repeat(100)), {
            budget: { maxPromptTokens: 30, reserveForResponse: 0 },
            compression: new SlidingWindowCompression(),
        });

        await loop.run('goal');

        const sent = client.requests[1].messages ?? [];
        expect(estimator.estimateMessages(sent)).toBeLessThanOrEqual(30);
        expect(sent.some((m) => m.role === 'tool')).toBe(false);
        expect(sent.some((m) => m.toolCalls !== undefined)).toBe(false);
    });

    it('throws ContextBudgetError without sending a request when system+goal alone exceed the budget', async () => {
        const client = new ScriptedLLMClient([{ text: 'x' }]);
        const loop = new AgentLoop(client, undefined, {
            systemPrompt: 's'.repeat(200), // ≈54 tokens
            budget: { maxPromptTokens: 30, reserveForResponse: 0 },
        });

        let caught: unknown;
        try {
            await loop.run('goal');
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(ContextBudgetError);
        expect((caught as ContextBudgetError).limitTokens).toBe(30);
        expect((caught as ContextBudgetError).estimatedTokens).toBeGreaterThan(30);
        expect(client.requests).toHaveLength(0);
    });
});

describe('tool result size control', () => {
    it('truncates an oversized tool result to maxToolResultChars including the marker', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: 'done' }]);
        const loop = new AgentLoop(client, diceRegistry(() => 'x'.repeat(5000)), {
            maxToolResultChars: 1000,
        });

        await loop.run('goal');

        const toolMsg = (client.requests[1].messages ?? []).find((m) => m.role === 'tool');
        expect(toolMsg?.content.length).toBeLessThanOrEqual(1000);
        expect(toolMsg?.content.endsWith('…[truncated]')).toBe(true);
    });

    it('returns the full tool result when maxToolResultChars is not configured', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: 'done' }]);
        const loop = new AgentLoop(client, diceRegistry(() => 'x'.repeat(5000)));

        await loop.run('goal');

        const toolMsg = (client.requests[1].messages ?? []).find((m) => m.role === 'tool');
        expect(toolMsg?.content).toBe('x'.repeat(5000));
    });
});

describe('observation hooks and run result', () => {
    it('fires hooks per iteration in loop order', async () => {
        const events: string[] = [];
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: 'done' }]);
        const loop = new AgentLoop(client, diceRegistry(), {}, {
            hooks: {
                onIterationStart: (i) => events.push(`start${i}`),
                onResponse: (i) => events.push(`resp${i}`),
                onToolCall: (tc, result) => events.push(`tool:${tc.name}=${result}`),
            },
        });

        await loop.run('goal');

        expect(events).toEqual(['start1', 'resp1', 'tool:roll_dice=4', 'start2', 'resp2']);
    });

    it('aggregates usage across iterations', async () => {
        const client = new ScriptedLLMClient([
            { toolCalls: [DICE_CALL], usage: { promptTokens: 10, completionTokens: 5 } },
            { text: 'done', usage: { promptTokens: 20, completionTokens: 8 } },
        ]);

        const result = await new AgentLoop(client, diceRegistry()).run('goal');

        expect(result.usage).toEqual({ promptTokens: 30, completionTokens: 13 });
    });

    it('skips rounds where the provider omits usage instead of failing', async () => {
        const client = new ScriptedLLMClient([
            { toolCalls: [DICE_CALL] }, // 无 usage
            { text: 'done', usage: { promptTokens: 20, completionTokens: 8 } },
        ]);

        const result = await new AgentLoop(client, diceRegistry()).run('goal');

        expect(result.usage.promptTokens).toBe(20);
        expect(result.usage.completionTokens).toBe(8);
        expect(result.usage.totalTokens).toBeUndefined();
    });

    it('keeps the loop running when a hook throws, logging a warning', async () => {
        const warn = jest.fn();
        const client = new ScriptedLLMClient([{ text: 'done' }]);
        const loop = new AgentLoop(client, undefined, {}, {
            logger: { log: jest.fn(), warn, error: jest.fn() },
            hooks: {
                onResponse: () => {
                    throw new Error('hook boom');
                },
            },
        });

        const result = await loop.run('goal');

        expect(result.output).toBe('done');
        expect(warn).toHaveBeenCalled();
    });
});

describe('tool-less runs', () => {
    it('runs without a registry and sends no tool definitions', async () => {
        const client = new ScriptedLLMClient([{ text: 'ok' }]);
        const loop = new AgentLoop(client);

        const result = await loop.run('goal');

        expect(result.output).toBe('ok');
        expect(Object.prototype.hasOwnProperty.call(client.requests[0], 'tools')).toBe(false);
    });
});

describe('ToolRegistry', () => {
    it('rejects duplicate registration of the same tool name', () => {
        const registry = new ToolRegistry();
        registry.register(diceTool());
        expect(() => registry.register(diceTool())).toThrowError(/duplicate tool registration/);
    });

    it('returns definitions in registration order', () => {
        const registry = new ToolRegistry();
        registry.register({
            definition: { name: 'first', description: '', parameters: { type: 'object' } },
            execute: () => '1',
        });
        registry.register({
            definition: { name: 'second', description: '', parameters: { type: 'object' } },
            execute: () => '2',
        });
        expect(registry.definitions().map((d) => d.name)).toEqual(['first', 'second']);
    });
});
