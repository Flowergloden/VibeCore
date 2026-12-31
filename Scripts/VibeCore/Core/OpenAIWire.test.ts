import { buildOpenAIBody, buildOpenAIHeaders, parseOpenAIResponse, redactSecret } from './OpenAIWire';

describe('buildOpenAIBody', () => {
    it('serializes tools into OpenAI wire function definitions', () => {
        const body = buildOpenAIBody(
            {
                messages: [{ role: 'user', content: '掷骰子' }],
                tools: [
                    {
                        name: 'roll_dice',
                        description: '掷骰子',
                        parameters: { type: 'object', properties: { faces: { type: 'number' } } },
                    },
                ],
            },
            [{ role: 'user', content: '掷骰子' }],
            {},
            'fallback-model',
        );

        expect(body.tools).toEqual([
            {
                type: 'function',
                function: {
                    name: 'roll_dice',
                    description: '掷骰子',
                    parameters: { type: 'object', properties: { faces: { type: 'number' } } },
                },
            },
        ]);
    });

    it('omits the tools key when request.tools is undefined', () => {
        const body = buildOpenAIBody({ messages: [] }, [], {}, 'm');
        expect(Object.prototype.hasOwnProperty.call(body, 'tools')).toBe(false);
    });

    it('merges params with request > defaults > fallbackModel priority and keeps explicit 0', () => {
        const body = buildOpenAIBody(
            { messages: [], temperature: 0 },
            [],
            { temperature: 0.7, topP: 0.9, maxTokens: 64, model: 'defaults-model' },
            'fallback-model',
        );
        expect(body.model).toBe('defaults-model');
        expect(body.temperature).toBe(0);
        expect(body.top_p).toBe(0.9);
        expect(body.max_tokens).toBe(64);
    });

    it('falls back to fallbackModel and maps responseFormat/stop', () => {
        const body = buildOpenAIBody(
            { messages: [], responseFormat: { type: 'json_object' }, stopSequences: ['END'] },
            [],
            {},
            'fallback-model',
        );
        expect(body.model).toBe('fallback-model');
        expect(body.response_format).toEqual({ type: 'json_object' });
        expect(body.stop).toEqual(['END']);
    });

    it('omits tool_choice and response_format when toolChoice/responseJsonSchema/responseFormat are absent', () => {
        const body = buildOpenAIBody({ messages: [] }, [], {}, 'm');
        expect(Object.prototype.hasOwnProperty.call(body, 'tool_choice')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(body, 'response_format')).toBe(false);
    });

    it('passes enum toolChoice through and maps { name } to a function target', () => {
        const autoBody = buildOpenAIBody({ messages: [], toolChoice: 'required' }, [], {}, 'm');
        expect(autoBody.tool_choice).toBe('required');

        const namedBody = buildOpenAIBody({ messages: [], toolChoice: { name: 'roll_dice' } }, [], {}, 'm');
        expect(namedBody.tool_choice).toEqual({ type: 'function', function: { name: 'roll_dice' } });
    });

    it('serializes responseJsonSchema as json_schema response_format and prefers it over responseFormat', () => {
        const schema = { type: 'object', properties: { hp: { type: 'number' } } };
        const body = buildOpenAIBody(
            {
                messages: [],
                responseFormat: { type: 'json_object' },
                responseJsonSchema: { name: 'stat', schema, strict: true },
            },
            [],
            {},
            'm',
        );
        expect(body.response_format).toEqual({
            type: 'json_schema',
            json_schema: { name: 'stat', schema, strict: true },
        });
    });

    it('merges extraBody last so conflicting keys override standard fields', () => {
        const body = buildOpenAIBody(
            { messages: [], extraBody: { model: 'override-model', custom_param: 1 } },
            [],
            {},
            'fallback-model',
        );
        expect(body.model).toBe('override-model');
        expect(body.custom_param).toBe(1);
    });
});

describe('parseOpenAIResponse', () => {
    it('parses text, camelCase usage, and finishReason', () => {
        const response = parseOpenAIResponse(
            JSON.stringify({
                choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
                model: 'm',
            }),
        );
        expect(response.text).toBe('hi');
        expect(response.usage).toEqual({ promptTokens: 1, completionTokens: 2, totalTokens: 3 });
        expect(response.model).toBe('m');
        expect(response.finishReason).toBe('stop');
        expect(response.toolCalls).toBeUndefined();
    });

    it('parses a mixed response with content and tool_calls', () => {
        const response = parseOpenAIResponse(
            JSON.stringify({
                choices: [
                    {
                        message: {
                            content: '我掷一下',
                            tool_calls: [
                                { id: 'call_1', type: 'function', function: { name: 'roll_dice', arguments: '{"faces":6}' } },
                            ],
                        },
                    },
                ],
            }),
        );
        expect(response.text).toBe('我掷一下');
        expect(response.toolCalls).toEqual([{ id: 'call_1', name: 'roll_dice', arguments: '{"faces":6}' }]);
    });

    it('parses a pure tool-call response with null content into empty text', () => {
        const response = parseOpenAIResponse(
            JSON.stringify({
                choices: [
                    {
                        message: {
                            content: null,
                            tool_calls: [
                                { id: 'call_9', type: 'function', function: { name: 'tool_a', arguments: '{}' } },
                            ],
                        },
                    },
                ],
            }),
        );
        expect(response.text).toBe('');
        expect(response.toolCalls).toEqual([{ id: 'call_9', name: 'tool_a', arguments: '{}' }]);
    });

    it('returns toolCalls undefined when tool_calls is absent', () => {
        const response = parseOpenAIResponse(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
        expect(response.toolCalls).toBeUndefined();
        expect(response.text).toBe('ok');
    });

    it('throws a non-retryable error on invalid json or missing choices', () => {
        expect(() => parseOpenAIResponse('not json')).toThrowError(
            expect.objectContaining({ message: 'invalid response json', retryable: false }),
        );
        expect(() => parseOpenAIResponse('{}')).toThrowError(
            expect.objectContaining({ message: 'invalid response json', retryable: false }),
        );
    });
});

describe('buildOpenAIHeaders', () => {
    it('builds the Authorization bearer header and content type', () => {
        expect(buildOpenAIHeaders('k')).toEqual({ Authorization: 'Bearer k', 'Content-Type': 'application/json' });
    });
});

describe('redactSecret', () => {
    it('replaces the secret with *** and leaves other text intact', () => {
        expect(redactSecret('failed with sk-abc123 token', 'sk-abc123')).toBe('failed with *** token');
        expect(redactSecret('no secret here', 'sk-abc123')).toBe('no secret here');
        expect(redactSecret('anything', '')).toBe('anything');
    });
});