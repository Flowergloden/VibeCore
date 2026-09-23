import { ToolCall } from '../Core/Chat';
import { FetchLLMClient } from '../Core/FetchLLMClient';
import { LLMClient, LLMRequest, LLMResponse } from '../Core/types';
import { AgentLoop } from './AgentLoop';
import { ToolRegistry } from './ToolRegistry';
import { AgentTool, MaxIterationsError } from './types';

interface ScriptStep {
    text?: string;
    toolCalls?: ToolCall[];
}

/** 脚本化 LLMClient：按序返回预设响应；脚本用尽后重复最后一步。记录每次请求。 */
class ScriptedLLMClient implements LLMClient {
    readonly requests: LLMRequest[] = [];

    constructor(private readonly script: ScriptStep[]) {}

    async complete(request: LLMRequest, _signal?: AbortSignal): Promise<LLMResponse> {
        this.requests.push(request);
        const step = this.script[Math.min(this.requests.length - 1, this.script.length - 1)];
        return { text: step.text ?? '', toolCalls: step.toolCalls };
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

const DICE_CALL: ToolCall = { id: 'call_1', name: 'roll_dice', arguments: '{"faces":6}' };

describe('AgentLoop', () => {
    it('executes a single tool round then converges to the final text', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: '掷出了 4' }]);
        const registry = new ToolRegistry();
        let receivedArgs = '';
        registry.register(diceTool((argsJson) => {
            receivedArgs = argsJson;
            return '4';
        }));
        const loop = new AgentLoop(client, registry);

        const result = await loop.run('掷个骰子');

        expect(result).toBe('掷出了 4');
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
        const loop = new AgentLoop(client, new ToolRegistry());

        const result = await loop.run('问句', '系统提示');

        expect(result).toBe('直接答复');
        expect(client.requests).toHaveLength(1);
        expect(client.requests[0].messages?.[0]).toEqual({ role: 'system', content: '系统提示' });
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

        expect(result).toBe('done');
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

        expect(result).toBe('已处理');
        const history = client.requests[1].messages ?? [];
        const toolMsg = history.find((m) => m.role === 'tool');
        expect(toolMsg?.toolCallId).toBe('c1');
        expect(toolMsg?.content).toContain('unknown_tool');
        expect(toolMsg?.content).toContain('error');
    });

    it('feeds back the exception message when a tool throws', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }, { text: '改天再掷' }]);
        const registry = new ToolRegistry();
        registry.register(diceTool(() => {
            throw new Error('dice exploded');
        }));
        const loop = new AgentLoop(client, registry);

        const result = await loop.run('掷骰子');

        expect(result).toBe('改天再掷');
        const history = client.requests[1].messages ?? [];
        expect(history.find((m) => m.role === 'tool')?.content).toBe('error: dice exploded');
    });

    it('throws MaxIterationsError after maxIterations tool responses without a new request', async () => {
        const client = new ScriptedLLMClient([{ toolCalls: [DICE_CALL] }]); // 永远 toolCalls
        const registry = new ToolRegistry();
        registry.register(diceTool());
        const loop = new AgentLoop(client, registry, { maxIterations: 3 });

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
        const registry = new ToolRegistry();
        const controller = new AbortController();
        registry.register(diceTool(() => {
            controller.abort(); // 工具执行期间调用方中止
            return '4';
        }));
        const loop = new AgentLoop(client, registry, { signal: controller.signal });

        await expect(loop.run('goal')).rejects.toMatchObject({ message: 'aborted', retryable: false });
        expect(client.requests).toHaveLength(1); // 中止后不再发起新请求
    });

    it('rejects before the first request when the signal is already aborted', async () => {
        const client = new ScriptedLLMClient([{ text: 'x' }]);
        const controller = new AbortController();
        controller.abort();
        const loop = new AgentLoop(client, new ToolRegistry(), { signal: controller.signal });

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
            const registry = new ToolRegistry();
            registry.register(diceTool());
            return new AgentLoop(llmClient, registry).run('掷个骰子');
        };

        const fromFetch = await runWith(fetchClient);
        const fromScripted = await runWith(scriptedClient);

        expect(fromFetch).toBe('掷出了 4');
        expect(fromScripted).toBe('掷出了 4');
        expect(fetchCalls).toHaveLength(2);
        expect(scriptedClient.requests).toHaveLength(2);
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