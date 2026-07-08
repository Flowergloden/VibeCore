export interface LLMRequest {
    prompt: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    stopSequences?: string[];
}

export interface LLMUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens?: number;
}

export interface LLMResponse {
    text: string;
    usage?: LLMUsage;
    model?: string;
    finishReason?: string;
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
