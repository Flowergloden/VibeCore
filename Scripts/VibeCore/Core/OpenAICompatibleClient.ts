import { toWireMessages } from './Chat';
import { LLMClient, LLMRequest, LLMRequestError, LLMResponse, LLMUsage, ModelCallParams } from './types';

/** C++ 桥（UVRLLMSubsystem）在 TS 侧的结构化声明，仿 Entry.ts 对 VRDialogue 的声明方式。 */
export interface VRLLMBridge {
    SendLLMRequest(requestJson: string): number;
    CancelLLMRequest(handleId: number): void;
    OnLLMResponse: {
        Add(cb: (handleId: number, bSuccess: boolean, statusCode: number, body: string) => void): void;
    };
}

/** OpenAI 兼容客户端配置。baseUrl 指向任意 OpenAI 兼容端点（DeepSeek/通义/Kimi/vLLM/LiteLLM proxy）。 */
export interface OpenAICompatibleConfig {
    bridge: VRLLMBridge;
    baseUrl: string;
    apiKey: string;
    model: string;
    defaults?: ModelCallParams;
    timeoutSeconds?: number;
    maxRetries?: number;
}

/** OpenAI chat/completions 响应中关心的字段（snake_case wire 形状）。 */
interface OpenAIResponse {
    choices?: Array<{
        message?: { content?: unknown };
        finish_reason?: string;
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
    };
    model?: string;
}

/** pending 请求条目。settle 时三者齐全清理：clearTimeout + removeEventListener + 删 pending map。 */
interface PendingEntry {
    resolve: (value: LLMResponse) => void;
    reject: (reason: unknown) => void;
    timer: ReturnType<typeof setTimeout>;
    onAbort: () => void;
    signal?: AbortSignal;
    onResponse: (bSuccess: boolean, statusCode: number, body: string) => void;
}

/**
 * 手写 OpenAI 兼容客户端：经 C++ 桥（VRLLMBridge）发 HTTP，Promise 化，
 * 支持超时/abort 清理与指数退避重试。零依赖，纯 tsc 管线。
 */
export class OpenAICompatibleClient implements LLMClient {
    private readonly config: OpenAICompatibleConfig;
    private readonly maxRetries: number;
    private readonly pending = new Map<number, PendingEntry>();

    constructor(config: OpenAICompatibleConfig) {
        this.config = config;
        this.maxRetries = config.maxRetries ?? 2;
        // 构造时只 Add 一次；dispatcher 按 handleId 路由到 pending 条目。
        config.bridge.OnLLMResponse.Add(this.dispatcher);
    }

    /** 单次 LLM 调用。signal 中止时取消桥请求并 reject。 */
    complete(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse> {
        return this.attempt(request, signal, 0);
    }

    /** 桥响应分发器：settle 清理后把响应交给该次尝试的 onResponse。 */
    private readonly dispatcher = (handleId: number, bSuccess: boolean, statusCode: number, body: string): void => {
        this.settle(handleId, (entry) => {
            entry.onResponse(bSuccess, statusCode, body);
        });
    };

    /** 单次发送尝试（attempt 从 0 起，重试时 attempt+1）。 */
    private attempt(request: LLMRequest, signal: AbortSignal | undefined, attempt: number): Promise<LLMResponse> {
        return new Promise<LLMResponse>((resolve, reject) => {
            const prompt = request.prompt;
            if (signal?.aborted) {
                reject(new LLMRequestError('aborted', { retryable: false }));
                return;
            }

            let messages: Record<string, unknown>[];
            if (request.messages !== undefined) {
                messages = toWireMessages(request.messages);
            } else {
                if (prompt === undefined) {
                    reject(new LLMRequestError('messages or prompt required', { retryable: false }));
                    return;
                }
                messages = this.buildLegacyMessages(request, prompt);
            }

            const body = this.buildBody(request, messages);
            const url = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
            const headers: Record<string, string> = {
                Authorization: `Bearer ${this.config.apiKey}`,
                'Content-Type': 'application/json',
            };

            const handleId = this.config.bridge.SendLLMRequest(
                JSON.stringify({ method: 'POST', url, headers, body: JSON.stringify(body) }),
            );
            if (handleId === -1) {
                reject(new LLMRequestError('bridge rejected request', { retryable: false }));
                return;
            }

            const onAbort = (): void => {
                this.config.bridge.CancelLLMRequest(handleId);
                this.settle(handleId, (entry) => {
                    entry.reject(new LLMRequestError('aborted', { retryable: false }));
                });
            };

            const timer = setTimeout(() => {
                this.config.bridge.CancelLLMRequest(handleId);
                this.settle(handleId, (entry) => {
                    entry.reject(new LLMRequestError('timeout', { retryable: true }));
                });
            }, (this.config.timeoutSeconds ?? 30) * 1000);

            signal?.addEventListener('abort', onAbort);

            const onResponse = (bSuccess: boolean, statusCode: number, responseBody: string): void => {
                if (bSuccess && statusCode >= 200 && statusCode < 300) {
                    this.resolveSuccess(responseBody, resolve, reject);
                    return;
                }
                const retryable = !bSuccess || statusCode >= 500 || statusCode === 429;
                if (retryable && attempt < this.maxRetries) {
                    const backoffMs = 100 * Math.pow(2, attempt);
                    setTimeout(() => {
                        if (signal?.aborted) {
                            reject(new LLMRequestError('aborted', { retryable: false }));
                            return;
                        }
                        this.attempt(request, signal, attempt + 1).then(resolve, reject);
                    }, backoffMs);
                    return;
                }
                reject(new LLMRequestError('request failed', { status: statusCode, retryable }));
            };

            const entry: PendingEntry = { resolve, reject, timer, onAbort, signal, onResponse };
            this.pending.set(handleId, entry);
        });
    }

    /** 2xx 响应解析：JSON.parse → choices[0].message.content → LLMResponse。 */
    private resolveSuccess(
        body: string,
        resolve: (value: LLMResponse) => void,
        reject: (reason: unknown) => void,
    ): void {
        let parsed: OpenAIResponse;
        try {
            parsed = JSON.parse(body) as OpenAIResponse;
        } catch {
            reject(new LLMRequestError('invalid response json', { retryable: false }));
            return;
        }
        const content = parsed.choices?.[0]?.message?.content;
        if (typeof content !== 'string') {
            reject(new LLMRequestError('invalid response json', { retryable: false }));
            return;
        }
        resolve({
            text: content,
            usage: this.toUsage(parsed.usage),
            model: parsed.model,
            finishReason: parsed.choices?.[0]?.finish_reason,
        });
    }

    /** OpenAI snake_case usage → LLMUsage camelCase。 */
    private toUsage(usage: OpenAIResponse['usage']): LLMUsage | undefined {
        if (usage === undefined) {
            return undefined;
        }
        return {
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            totalTokens: usage.total_tokens,
        };
    }

    /** legacy 路径：system（若有）+ user prompt。 */
    private buildLegacyMessages(request: LLMRequest, prompt: string): Record<string, unknown>[] {
        const messages: Record<string, unknown>[] = [];
        if (request.systemPrompt !== undefined) {
            messages.push({ role: 'system', content: request.systemPrompt });
        }
        messages.push({ role: 'user', content: prompt });
        return messages;
    }

    /** 组装 OpenAI body：request 显式值 ← config.defaults ← config.model。 */
    private buildBody(request: LLMRequest, messages: Record<string, unknown>[]): Record<string, unknown> {
        const defaults = this.config.defaults ?? {};
        const body: Record<string, unknown> = {
            model: request.model ?? defaults.model ?? this.config.model,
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
        if (request.responseFormat?.type === 'json_object') {
            body.response_format = { type: 'json_object' };
        }
        return body;
    }

    /** settle 清理（三者齐全）：clearTimeout + removeEventListener + 删 pending；防泄漏与迟到二次结算。 */
    private settle(handleId: number, action: (entry: PendingEntry) => void): void {
        const entry = this.pending.get(handleId);
        if (entry === undefined) {
            return; // 已结算或未知 handle：迟到回调直接丢弃
        }
        this.pending.delete(handleId);
        clearTimeout(entry.timer);
        entry.signal?.removeEventListener('abort', entry.onAbort);
        action(entry);
    }
}