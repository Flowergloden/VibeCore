import { FetchLLMClient } from './FetchLLMClient';

const API_KEY = 'test-key-sk-123456';

interface RecordedCall {
    url: string;
    init: RequestInit;
}

/** 脚本化 fetch mock：按序返回预设响应；'never' 步骤挂起直到 abort。 */
class FakeFetch {
    readonly calls: RecordedCall[] = [];
    constructor(private readonly script: Array<(init: RequestInit) => Promise<Response> | Response>) {}

    impl = (async (url: string, init?: RequestInit): Promise<Response> => {
        const requestInit = init ?? {};
        this.calls.push({ url, init: requestInit });
        const step = this.script[Math.min(this.calls.length - 1, this.script.length - 1)];
        return await step(requestInit);
    }) as typeof fetch;
}

function okResponse(body: unknown): Response {
    return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response;
}

function errResponse(status: number): Response {
    return { ok: false, status, text: async () => 'upstream error body' } as unknown as Response;
}

/** 挂起直到 signal abort 的 fetch，模拟真实网络栈对 AbortSignal 的行为。 */
function hangingResponse(): (init: RequestInit) => Promise<Response> {
    return (init) =>
        new Promise<Response>((_, reject) => {
            const signal = init.signal as AbortSignal | null;
            signal?.addEventListener('abort', () => reject(new Error('aborted by signal')));
        });
}

function makeClient(fake: FakeFetch, overrides: Partial<ConstructorParameters<typeof FetchLLMClient>[0]> = {}) {
    return new FetchLLMClient({
        baseUrl: 'https://api.example.com/v1/',
        apiKey: API_KEY,
        model: 'test-model',
        fetchImpl: fake.impl,
        ...overrides,
    });
}

describe('FetchLLMClient', () => {
    it('posts to trimmed /chat/completions and parses a successful response', async () => {
        const fake = new FakeFetch([
            () =>
                okResponse({
                    choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
                }),
        ]);
        const client = makeClient(fake);

        const response = await client.complete({ messages: [{ role: 'user', content: 'hello' }] });

        expect(response.text).toBe('hi');
        expect(response.usage).toEqual({ promptTokens: 1, completionTokens: 2, totalTokens: 3 });
        expect(fake.calls).toHaveLength(1);
        expect(fake.calls[0].url).toBe('https://api.example.com/v1/chat/completions');
        expect(fake.calls[0].init.method).toBe('POST');
        expect((fake.calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`);
    });

    it('serializes tools in the request body without leaking the apiKey into the body', async () => {
        const fake = new FakeFetch([() => okResponse({ choices: [{ message: { content: '' } }] })]);
        const client = makeClient(fake);

        await client.complete({
            messages: [{ role: 'user', content: 'roll' }],
            tools: [
                {
                    name: 'roll_dice',
                    description: '掷骰子',
                    parameters: { type: 'object', properties: { faces: { type: 'number' } } },
                },
            ],
        });

        const body = fake.calls[0].init.body as string;
        expect(body).not.toContain(API_KEY);
        const parsed = JSON.parse(body) as { tools: Array<{ type: string; function: { name: string } }> };
        expect(parsed.tools[0].type).toBe('function');
        expect(parsed.tools[0].function.name).toBe('roll_dice');
    });

    it('rejects 401 without retrying and the error message contains no apiKey', async () => {
        const fake = new FakeFetch([() => errResponse(401)]);
        const client = makeClient(fake);

        let caught: unknown;
        try {
            await client.complete({ messages: [{ role: 'user', content: 'hi' }] });
        } catch (err) {
            caught = err;
        }

        expect(caught).toMatchObject({ status: 401, retryable: false });
        expect((caught as Error).message).not.toContain(API_KEY);
        expect(fake.calls).toHaveLength(1);
    });

    it('retries on 500 with exponential backoff and then succeeds', async () => {
        const fake = new FakeFetch([() => errResponse(500), () => okResponse({ choices: [{ message: { content: 'ok' } }] })]);
        const client = makeClient(fake);

        const response = await client.complete({ messages: [{ role: 'user', content: 'hi' }] });

        expect(response.text).toBe('ok');
        expect(fake.calls).toHaveLength(2);
    });

    it('rejects with timeout (no retry) when the request exceeds timeoutSeconds', async () => {
        const fake = new FakeFetch([hangingResponse()]);
        const client = makeClient(fake, { timeoutSeconds: 0.01 });

        let caught: unknown;
        try {
            await client.complete({ messages: [{ role: 'user', content: 'hi' }] });
        } catch (err) {
            caught = err;
        }

        expect(caught).toMatchObject({ message: 'timeout', retryable: true });
        expect((caught as Error).message).not.toContain(API_KEY);
        expect(fake.calls).toHaveLength(1);
    });

    it('rejects with aborted without calling fetch when the signal is pre-aborted', async () => {
        const fake = new FakeFetch([hangingResponse()]);
        const client = makeClient(fake);
        const controller = new AbortController();
        controller.abort();

        await expect(client.complete({ messages: [{ role: 'user', content: 'hi' }] }, controller.signal)).rejects.toMatchObject({
            message: 'aborted',
            retryable: false,
        });
        expect(fake.calls).toHaveLength(0);
    });

    it('includes the underlying network error cause after retries are exhausted', async () => {
        const networkError = new TypeError('fetch failed: connect ECONNREFUSED 127.0.0.1:443');
        const fake = new FakeFetch([() => Promise.reject(networkError), () => Promise.reject(networkError)]);
        const client = makeClient(fake, { maxRetries: 1 });

        let caught: unknown;
        try {
            await client.complete({ messages: [{ role: 'user', content: 'hi' }] });
        } catch (err) {
            caught = err;
        }

        expect(caught).toMatchObject({ retryable: true });
        expect((caught as Error).message).toContain('request failed');
        expect((caught as Error).message).toContain('ECONNREFUSED');
        expect((caught as Error).message).not.toContain(API_KEY);
        expect(fake.calls).toHaveLength(2); // 初始 1 次 + maxRetries 1 次
    });
    it('rejects when both messages and prompt are missing', async () => {
        const fake = new FakeFetch([]);
        const client = makeClient(fake);

        await expect(client.complete({})).rejects.toThrow('messages or prompt required');
        expect(fake.calls).toHaveLength(0);
    });
});