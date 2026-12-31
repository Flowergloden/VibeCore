import { ToolCall } from './Chat';
import { LLMRequest, LLMRequestError, LLMResponse, LLMUsage, ModelCallParams, ToolDefinition } from './types';

/** OpenAI chat/completions 响应中关心的字段（snake_case wire 形状）。 */
interface OpenAIResponseWire {
    choices?: Array<{
        message?: {
            content?: unknown;
            tool_calls?: ToolCallWire[];
        };
        finish_reason?: string;
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
    };
    model?: string;
}

/**
 * 组装 OpenAI chat/completions 请求 body：request 显式值 ← defaults ← fallbackModel。
 * tools 提供且非空时序列化为 `{type: 'function', function: {name, description, parameters}}` 数组；
 * 未提供时不含 `tools` 键。
 */
export function buildOpenAIBody(
    request: LLMRequest,
    messages: Record<string, unknown>[],
    defaults: ModelCallParams,
    fallbackModel: string,
): Record<string, unknown> {
    const body: Record<string, unknown> = {
        model: request.model ?? defaults.model ?? fallbackModel,
        messages,
    };

    const temperature = request.temperature ?? defaults.temperature;
    if (temperature !== undefined) {
        body.temperature = temperature;
    }
    const topP = request.topP ?? defaults.topP;
    if (topP !== undefined) {
        body.top_p = topP;
    }
    const maxTokens = request.maxTokens ?? defaults.maxTokens;
    if (maxTokens !== undefined) {
        body.max_tokens = maxTokens;
    }
    const stopSequences = request.stopSequences ?? defaults.stopSequences;
    if (stopSequences !== undefined) {
        body.stop = stopSequences;
    }
    if (request.responseJsonSchema !== undefined) {
        body.response_format = {
            type: 'json_schema',
            json_schema: {
                name: request.responseJsonSchema.name,
                schema: request.responseJsonSchema.schema,
                ...(request.responseJsonSchema.strict !== undefined
                    ? { strict: request.responseJsonSchema.strict }
                    : {}),
            },
        };
    } else if (request.responseFormat?.type === 'json_object') {
        body.response_format = { type: 'json_object' };
    }
    if (request.tools !== undefined && request.tools.length > 0) {
        body.tools = request.tools.map(toWireToolDefinition);
    }
    if (request.toolChoice !== undefined) {
        body.tool_choice =
            typeof request.toolChoice === 'string'
                ? request.toolChoice
                : { type: 'function', function: { name: request.toolChoice.name } };
    }
    if (request.extraBody !== undefined) {
        // 逃生舱最后合并：键冲突时以 extraBody 为准（可覆盖 model 等标准字段）
        Object.assign(body, request.extraBody);
    }
    return body;
}

/** ToolDefinition → OpenAI wire tools 项。 */
export function toWireToolDefinition(def: ToolDefinition): Record<string, unknown> {
    return {
        type: 'function',
        function: {
            name: def.name,
            description: def.description,
            parameters: def.parameters,
        },
    };
}

/**
 * 解析 OpenAI chat/completions 响应体：
 * - 非法 JSON 或缺 choices[0].message → 抛 LLMRequestError('invalid response json')；
 * - content 为字符串时作为 text，为 null/缺失（纯工具调用响应）时 text = ''；
 * - message.tool_calls 非空时解析为 camelCase ToolCall 列表，否则 toolCalls 为 undefined。
 */
export function parseOpenAIResponse(body: string): LLMResponse {
    let parsed: OpenAIResponseWire;
    try {
        parsed = JSON.parse(body) as OpenAIResponseWire;
    } catch {
        throw new LLMRequestError('invalid response json', { retryable: false });
    }
    const choice = parsed.choices?.[0];
    if (choice?.message === undefined) {
        throw new LLMRequestError('invalid response json', { retryable: false });
    }
    const message = choice.message;
    return {
        text: typeof message.content === 'string' ? message.content : '',
        usage: toUsage(parsed.usage),
        model: parsed.model,
        finishReason: choice.finish_reason,
        toolCalls: parseToolCalls(message.tool_calls),
    };
}

/** OpenAI wire 形状的单条 tool_call。 */
interface ToolCallWire {
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
}

/** wire tool_calls → camelCase ToolCall 列表；缺失/空 → undefined。 */
function parseToolCalls(wire: ToolCallWire[] | undefined): ToolCall[] | undefined {
    if (wire === undefined || wire.length === 0) {
        return undefined;
    }
    const result: ToolCall[] = [];
    for (const tc of wire) {
        if (tc?.function?.name === undefined) {
            continue;
        }
        result.push({
            id: tc.id ?? '',
            name: tc.function.name,
            arguments: tc.function.arguments ?? '{}',
        });
    }
    return result.length > 0 ? result : undefined;
}

/** OpenAI snake_case usage → LLMUsage camelCase。 */
function toUsage(usage: OpenAIResponseWire['usage']): LLMUsage | undefined {
    if (usage === undefined) {
        return undefined;
    }
    return {
        promptTokens: usage.prompt_tokens ?? 0,
        completionTokens: usage.completion_tokens ?? 0,
        totalTokens: usage.total_tokens,
    };
}

/**
 * 构造 OpenAI 请求头（Authorization + Content-Type）。
 * 这是全库唯一允许触碰 Authorization 头的地方；返回值不得进入任何日志路径。
 */
export function buildOpenAIHeaders(apiKey: string): Record<string, string> {
    return {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
    };
}

/** 简单脱敏：把密钥字符串替换为 ***。错误信息输出前的兜底处理。 */
export function redactSecret(text: string, secret: string): string {
    if (secret === '') {
        return text;
    }
    return text.split(secret).join('***');
}