import { OpenAICompatibleClient, VRLLMBridge } from './OpenAICompatibleClient';

interface FakeResponse {
    bSuccess: boolean;
    statusCode: number;
    body: string;
}

/**
 * Fake C++ 桥：记录请求 JSON 与取消调用；按序返回预设响应。
 * 回调经微任务触发（客户端在 SendLLMRequest 返回后才登记 pending 条目）。
 */
class FakeBridge implements VRLLMBridge {
    readonly sent: string[] = [];
    readonly cancelled: number[] = [];
    private readonly responses: FakeResponse[];
    private handleCounter = 0;
    private dispatcher: ((handleId: number, bSuccess: boolean, statusCode: number, body: string) => void) | null = null;

    constructor(responses: FakeResponse[]) {
        this.responses = responses;
    }

    OnLLMResponse = {
        Add: (cb: (handleId: number, bSuccess: boolean, statusCode: number, body: string) => void): void => {
            this.dispatcher = cb;
        },
    };

    SendLLMRequest(requestJson: string): number {
        this.sent.push(requestJson);
        const handleId = ++this.handleCounter;
        const response = this.responses[this.sent.length - 1];
        if (response !== undefined && this.dispatcher !== null) {
            Promise.resolve().then(() => {
                this.dispatcher?.(handleId, response.bSuccess, response.statusCode, response.body);
            });
        }
        return handleId;
    }

    CancelLLMRequest(handleId: number): void {
        this.cancelled.push(handleId);
    }
}

function makeClient(bridge: VRLLMBridge, overrides: Partial<ConstructorParameters<typeof OpenAICompatibleClient>[0]> = {}) {
    return new OpenAICompatibleClient({
        bridge,
        baseUrl: 'https://api.example.com/v1/',
        apiKey: 'test-key',
        model: 'test-model',
        ...overrides,
    });
}

describe('OpenAICompatibleClient', () => {
    it('parses a successful response into text, camelCase usage, and finishReason', async () => {
        const bridge = new FakeBridge([
            {
                bSuccess: true,
                statusCode: 200,
                body: JSON.stringify({
                    choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
                }),
            },
        ]);
        const client = makeClient(bridge);

        const response = await client.complete({ messages: [{ role: 'user', content: 'hello' }] });

        expect(response.text).toBe('hi');
        expect(response.usage).toEqual({ promptTokens: 1, completionTokens: 2, totalTokens: 3 });
        expect(response.finishReason).toBe('stop');

        // 请求形状：URL 去尾斜杠 + Authorization 头
        const sent = JSON.parse(bridge.sent[0]) as { url: string; headers: Record<string, string> };
        expect(sent.url).toBe('https://api.example.com/v1/chat/completions');
        expect(sent.headers.Authorization).toBe('Bearer test-key');
    });

    it('rejects immediately with status 401 and retryable=false on 401', async () => {
        const bridge = new FakeBridge([{ bSuccess: true, statusCode: 401, body: 'unauthorized' }]);
        const client = makeClient(bridge);

        const promise = client.complete({ messages: [{ role: 'user', content: 'hi' }] });

        await expect(promise).rejects.toMatchObject({ status: 401, retryable: false });
        expect(bridge.sent).toHaveLength(1);
    });

    it('retries maxRetries times on consecutive 500s then rejects', async () => {
        const bridge = new FakeBridge([
            { bSuccess: true, statusCode: 500, body: 'err' },
            { bSuccess: true, statusCode: 500, body: 'err' },
            { bSuccess: true, statusCode: 500, body: 'err' },
        ]);
        const client = makeClient(bridge, { maxRetries: 2 });

        const promise = client.complete({ messages: [{ role: 'user', content: 'hi' }] });

        await expect(promise).rejects.toMatchObject({ status: 500, retryable: true });
        // maxRetries=2 → 初始 1 次 + 2 次重试 = 3 次请求
        expect(bridge.sent).toHaveLength(3);
    });

    it('cancels the bridge request and rejects retryable on timeout', async () => {
        const bridge = new FakeBridge([]); // 永不响应
        const client = makeClient(bridge, { timeoutSeconds: 0.01 });

        const promise = client.complete({ messages: [{ role: 'user', content: 'hi' }] });

        await expect(promise).rejects.toMatchObject({ retryable: true });
        expect(bridge.cancelled).toContain(1);
    });

    it('rejects when both messages and prompt are missing', async () => {
        const bridge = new FakeBridge([]);
        const client = makeClient(bridge);

        await expect(client.complete({})).rejects.toThrow('messages or prompt required');
        expect(bridge.sent).toHaveLength(0);
    });
});
