import { toWireMessages } from './Chat';
import { buildOpenAIBody, buildOpenAIHeaders, parseOpenAIResponse, redactSecret } from './OpenAIWire';
import { LLMClient, LLMRequest, LLMRequestError, LLMResponse, ModelCallParams } from './types';

/** FetchLLMClient 配置。baseUrl 指向任意 OpenAI 兼容端点。运行期仅 Node 可用（Puerts V8 无 fetch）。 */
export interface FetchLLMClientConfig {
    baseUrl: string;
    apiKey: string;
    model: string;
    defaults?: ModelCallParams;
    timeoutSeconds?: number;
    maxRetries?: number;
    /** fetch 实现注入（默认全局 fetch），便于单测替换。 */
    fetchImpl?: typeof fetch;
}

/**
 * 基于 Node 18+ 全局 fetch 的 OpenAI 兼容客户端——首个真实可用传输层。
 * wire 组装/解析复用 Core/OpenAIWire，与 C++ 桥客户端行为对齐：
 * 超时（AbortController，默认 30s）、指数退避重试（默认 2 次）、
 * retryable = 网络失败 / 5xx / 429；401 等 4xx 不重试。
 * 错误信息经 redactSecret 兜底脱敏，永不包含 apiKey。
 */
export class FetchLLMClient implements LLMClient {
    private readonly config: FetchLLMClientConfig;
    private readonly maxRetries: number;
    private readonly fetchImpl: typeof fetch;

    constructor(config: FetchLLMClientConfig) {
        this.config = config;
        this.maxRetries = config.maxRetries ?? 2;
        this.fetchImpl = config.fetchImpl ?? fetch;
    }

    /** 单次 LLM 调用。signal 中止时立即 reject，错误信息不含密钥。 */
    complete(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse> {
        return this.attempt(request, signal, 0).catch((err: unknown) => {
            throw this.redactError(err);
        });
    }

    /** 单次发送尝试（attempt 从 0 起，重试时 attempt+1）。 */
    private async attempt(request: LLMRequest, signal: AbortSignal | undefined, attempt: number): Promise<LLMResponse> {
        if (signal?.aborted) {
            throw new LLMRequestError('aborted', { retryable: false });
        }
        if (request.messages === undefined && request.prompt === undefined) {
            throw new LLMRequestError('messages or prompt required', { retryable: false });
        }

        const messages =
            request.messages !== undefined
                ? toWireMessages(request.messages)
                : this.buildLegacyMessages(request, request.prompt as string);
        const body = buildOpenAIBody(request, messages, this.config.defaults ?? {}, this.config.model);
        const url = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`;

        // 超时与调用方中止共用一个 AbortController：谁先到谁生效。
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), (this.config.timeoutSeconds ?? 30) * 1000);
        const onCallerAbort = (): void => controller.abort();
        signal?.addEventListener('abort', onCallerAbort);

        try {
            const response = await this.fetchImpl(url, {
                method: 'POST',
                headers: buildOpenAIHeaders(this.config.apiKey),
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (response.ok) {
                return parseOpenAIResponse(await response.text());
            }
            const retryable = response.status >= 500 || response.status === 429;
            if (retryable && attempt < this.maxRetries) {
                return this.retryLater(request, signal, attempt);
            }
            const detail = await readErrorDetail(response);
            throw new LLMRequestError(`request failed: HTTP ${response.status}${detail}`, {
                status: response.status,
                retryable,
            });
        } catch (err) {
            if (err instanceof LLMRequestError) {
                throw err;
            }
            if (signal?.aborted) {
                throw new LLMRequestError('aborted', { retryable: false });
            }
            if (controller.signal.aborted) {
                // 调用方未中止而 controller 中止：只能是超时。超时不重试（与桥客户端语义一致）。
                throw new LLMRequestError('timeout', { retryable: true });
            }
            // 网络层失败（DNS/连接拒绝/TLS 等）：语义同桥客户端 bSuccess=false，可重试；
            // 最终失败时带上原始原因（complete() 的 redactError 已做密钥脱敏兜底）。
            if (attempt < this.maxRetries) {
                return this.retryLater(request, signal, attempt);
            }
            const cause = err instanceof Error ? err.message : String(err);
            throw new LLMRequestError(`request failed: ${cause}`, { retryable: true });
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onCallerAbort);
        }
    }

    /** 指数退避后发起下一次尝试；退避期间调用方中止则立即拒绝。 */
    private async retryLater(request: LLMRequest, signal: AbortSignal | undefined, attempt: number): Promise<LLMResponse> {
        const backoffMs = 100 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        if (signal?.aborted) {
            throw new LLMRequestError('aborted', { retryable: false });
        }
        return this.attempt(request, signal, attempt + 1);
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

    /** 错误信息脱敏兜底：理论上密钥从不进错误文本，这里做最后一道防线。 */
    private redactError(err: unknown): unknown {
        if (err instanceof Error && this.config.apiKey !== '' && err.message.includes(this.config.apiKey)) {
            const status = err instanceof LLMRequestError ? err.status : undefined;
            const retryable = err instanceof LLMRequestError ? err.retryable : false;
            return new LLMRequestError(redactSecret(err.message, this.config.apiKey), { status, retryable });
        }
        return err;
    }
}
/** 读取非 2xx 响应体的简短摘录用于错误诊断（截断 200 字符；读不出则为空串）。 */
async function readErrorDetail(response: Response): Promise<string> {
    try {
        const text = (await response.text()).trim();
        return text === '' ? '' : `: ${text.slice(0, 200)}`;
    } catch {
        return '';
    }
}