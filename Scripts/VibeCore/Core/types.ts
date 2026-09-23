import { ChatMessage, ToolCall } from './Chat';

export interface LLMRequest {
    /** legacy 路径：单次 prompt。新路径优先传 messages；两者皆缺时由 client reject。 */
    prompt?: string;
    /** 新路径：完整对话消息列表（优先于 prompt）。 */
    messages?: ChatMessage[];
    /** 覆盖默认模型。 */
    model?: string;
    /** 结构化输出准备：json_object 时 client 映射为 response_format。 */
    responseFormat?: { type: 'text' | 'json_object' };
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    stopSequences?: string[];
    /** 可选工具定义列表；提供时由 client 序列化为 OpenAI wire 的 `tools` 字段。 */
    tools?: ToolDefinition[];
}

/** OpenAI 兼容工具定义；parameters 为 JSON Schema 对象。 */
export interface ToolDefinition {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

/** 每 generator 模型调用参数（默认值合并层，见 BaseGenerator.defaultParams）。 */
export interface ModelCallParams {
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    model?: string;
    stopSequences?: string[];
    responseFormat?: 'text' | 'json_object';
}

/** LLM 调用错误。status 为 HTTP 状态码（网络/超时/中止时缺省）；retryable 标记是否可重试。 */
export class LLMRequestError extends Error {
    readonly status?: number;
    readonly retryable: boolean;

    constructor(message: string, opts: { status?: number; retryable: boolean }) {
        super(message);
        this.status = opts.status;
        this.retryable = opts.retryable;
    }
}

export interface LLMUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens?: number;
}

export interface LLMResponse {
    /** 文本输出。结构化输出（responseFormat=json_object）时以 JSON 字符串放在 text，schema 校验留给 generator。 */
    text: string;
    usage?: LLMUsage;
    model?: string;
    finishReason?: string;
    /** 响应携带的工具调用列表（camelCase）；无工具调用时为 undefined。 */
    toolCalls?: ToolCall[];
}

export interface GeneratorContext {
    readonly llmClient: LLMClient;
    readonly abortSignal?: AbortSignal;
    readonly logger?: GeneratorLogger;
}

export interface GeneratorLogger {
    log(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}

export interface LLMClient {
    complete(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse>;
}