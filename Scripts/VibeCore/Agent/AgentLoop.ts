import { ChatMessage, ToolCall } from '../Core/Chat';
import { AssembleParts, ContextAssembler, DefaultContextAssembler } from '../Core/ContextAssembler';
import { CompressionStrategy, NoCompression } from '../Core/Compression';
import { CharTokenEstimator, ContextBudget, TokenEstimator } from '../Core/TokenBudget';
import { Prompts } from '../Generated/Prompts';
import { GeneratorLogger, LLMClient, LLMRequest, LLMRequestError, LLMUsage, ModelCallParams } from '../Core/types';
import { ToolRegistry } from './ToolRegistry';
import {
    AgentHooks,
    AgentLoopConfig,
    AgentLoopOptions,
    AgentResult,
    ContextBudgetError,
    MaxIterationsError,
    OutputParseError,
} from './types';

/** 工具结果截断标记（计入 maxToolResultChars 上限）。 */
const TRUNCATED_MARK = '…[truncated]';

/**
 * 泛型 agent 循环：扩展面 = 配置（AgentLoopConfig）+ 派生钩子（buildParts/parseOutput）+ 注入 hooks（观测）。
 *
 * 循环体：输入经 buildParts → assembler 组装为消息列表 → 每轮请求前按 budget 压缩（链组原子，
 * 压缩后仍超限抛 ContextBudgetError）→ complete（携带合并参数 + tools）→ 响应含 toolCalls 则
 * 逐条串行执行并回传（未知工具/执行异常 → 错误文本 tool 消息）；纯文本 → parseOutput，
 * 失败回喂 user 消息续轮（≤ maxParseRetries，超限抛 OutputParseError，回喂计入迭代）；
 * 处理完第 maxIterations 次响应仍含 toolCalls → 抛 MaxIterationsError。
 */
export class AgentLoop<TInput = string, TOutput = string> {
    private readonly maxIterations: number;
    private readonly maxParseRetries: number;
    private readonly maxToolResultChars?: number;
    private readonly assembler: ContextAssembler;
    private readonly budget?: ContextBudget;
    private readonly compression: CompressionStrategy;
    private readonly estimator: TokenEstimator;
    private readonly systemPrompt?: string;
    private readonly signal?: AbortSignal;
    private readonly logger?: GeneratorLogger;
    private readonly hooks?: AgentHooks;

    constructor(
        private readonly llmClient: LLMClient,
        private readonly registry?: ToolRegistry,
        private readonly config: AgentLoopConfig = {},
        options: AgentLoopOptions = {},
    ) {
        this.maxIterations = config.maxIterations ?? 10;
        this.maxParseRetries = config.maxParseRetries ?? 2;
        this.maxToolResultChars = config.maxToolResultChars;
        this.assembler = config.assembler ?? new DefaultContextAssembler();
        this.budget = config.budget;
        this.compression = config.compression ?? new NoCompression();
        this.estimator = new CharTokenEstimator();
        this.signal = options.signal;
        this.logger = options.logger;
        this.hooks = options.hooks;
        if (config.systemPrompt !== undefined) {
            this.systemPrompt = config.systemPrompt;
        } else if (config.promptKey !== undefined) {
            const prompt = Prompts[config.promptKey];
            if (prompt === undefined) {
                throw new Error(`AgentLoop: prompt key "${config.promptKey}" not found in Prompts`);
            }
            this.systemPrompt = prompt;
        }
    }

    async run(input: TInput, overrides?: ModelCallParams): Promise<AgentResult<TOutput>> {
        let messages = this.assembler.assemble(this.buildParts(input));
        const usage: LLMUsage = { promptTokens: 0, completionTokens: 0 };
        let totalTokens: number | undefined;
        const parseErrors: string[] = [];

        for (let iteration = 1; ; iteration++) {
            if (this.signal?.aborted) {
                throw new LLMRequestError('aborted', { retryable: false });
            }

            // 预算防御：压缩（链组原子）后仍超限 → fail fast，不发起请求
            if (this.budget !== undefined) {
                messages = await this.compression.compress(messages, this.budget, this.estimator, {
                    llmClient: this.llmClient,
                    abortSignal: this.signal,
                    logger: this.logger,
                });
                const estimated = this.estimator.estimateMessages(messages);
                const limit = this.budget.maxPromptTokens - this.budget.reserveForResponse;
                if (estimated > limit) {
                    throw new ContextBudgetError(estimated, limit);
                }
            }

            this.fireHook(() => this.hooks?.onIterationStart?.(iteration));
            const response = await this.llmClient.complete(this.buildRequest(messages, overrides), this.signal);
            this.fireHook(() => this.hooks?.onResponse?.(iteration, response));
            if (response.usage !== undefined) {
                usage.promptTokens += response.usage.promptTokens;
                usage.completionTokens += response.usage.completionTokens;
                if (response.usage.totalTokens !== undefined) {
                    totalTokens = (totalTokens ?? 0) + response.usage.totalTokens;
                }
            }

            if (response.toolCalls === undefined || response.toolCalls.length === 0) {
                // 配置了结构化输出但未重写 parseOutput：fail fast（不进入回喂重试）
                if (
                    this.config.responseJsonSchema !== undefined &&
                    this.parseOutput === AgentLoop.prototype.parseOutput
                ) {
                    throw new Error(
                        'AgentLoop: responseJsonSchema is configured but parseOutput is not overridden; '
                        + 'non-string TOutput requires a parseOutput implementation',
                    );
                }
                try {
                    const output = this.parseOutput(response.text);
                    usage.totalTokens = totalTokens;
                    return { output, iterations: iteration, usage };
                } catch (err) {
                    const message = err instanceof Error ? err.message : String(err);
                    parseErrors.push(message);
                    if (parseErrors.length > this.maxParseRetries) {
                        throw new OutputParseError(parseErrors);
                    }
                    // 回喂消耗迭代：与"每次 LLM 请求计 1 次迭代"的口径一致
                    messages.push({ role: 'assistant', content: response.text });
                    messages.push({ role: 'user', content: `输出解析失败: ${message}，请重新输出` });
                    continue;
                }
            }

            messages.push({ role: 'assistant', content: response.text, toolCalls: response.toolCalls });
            for (const toolCall of response.toolCalls) {
                const result = await this.executeTool(toolCall);
                this.fireHook(() => this.hooks?.onToolCall?.(toolCall, result));
                messages.push({
                    role: 'tool',
                    toolCallId: toolCall.id,
                    name: toolCall.name,
                    content: result,
                });
            }
            if (iteration >= this.maxIterations) {
                this.logger?.warn(`agent loop reached maxIterations=${this.maxIterations}`);
                throw new MaxIterationsError(iteration);
            }
        }
    }

    /**
     * 输入组装钩子：默认 string → user 直通，其余类型 JSON.stringify 为 user 消息；
     * 附带解析后的 systemPrompt。派生类可重写以产出自定义 AssembleParts。
     */
    protected buildParts(input: TInput): AssembleParts {
        const userPrompt =
            typeof input === 'string' ? (input as unknown as string) : JSON.stringify(input) ?? '';
        return { systemPrompt: this.systemPrompt, userPrompt };
    }

    /**
     * 输出解析钩子：默认直通文本（TOutput = string）。
     * 声明非 string 输出类型的派生类必须重写本方法；
     * 配置 responseJsonSchema 而未重写时，首次收敛抛"缺少解析实现"错误。
     */
    protected parseOutput(text: string): TOutput {
        return text as unknown as TOutput;
    }

    /** 组装本轮请求：config.params ← run overrides 合并，三扩展字段仅在配置时出现。 */
    private buildRequest(messages: ChatMessage[], overrides?: ModelCallParams): LLMRequest {
        const merged = { ...this.config.params, ...overrides };
        const request: LLMRequest = { messages };
        if (merged.temperature !== undefined) {
            request.temperature = merged.temperature;
        }
        if (merged.topP !== undefined) {
            request.topP = merged.topP;
        }
        if (merged.maxTokens !== undefined) {
            request.maxTokens = merged.maxTokens;
        }
        if (merged.model !== undefined) {
            request.model = merged.model;
        }
        if (merged.stopSequences !== undefined) {
            request.stopSequences = merged.stopSequences;
        }
        if (merged.responseFormat !== undefined) {
            request.responseFormat = { type: merged.responseFormat };
        }
        if (this.config.responseJsonSchema !== undefined) {
            request.responseJsonSchema = this.config.responseJsonSchema;
        }
        if (this.config.toolChoice !== undefined) {
            request.toolChoice = this.config.toolChoice;
        }
        if (this.config.extraBody !== undefined) {
            request.extraBody = this.config.extraBody;
        }
        const definitions = this.registry?.definitions() ?? [];
        if (definitions.length > 0) {
            request.tools = definitions;
        }
        return request;
    }

    /** 执行单个工具调用：未知工具名与执行异常都转成错误文本回传；出口按 maxToolResultChars 截断。 */
    private async executeTool(toolCall: ToolCall): Promise<string> {
        const tool = this.registry?.get(toolCall.name);
        let result: string;
        if (tool === undefined) {
            result = `error: unknown tool "${toolCall.name}"`;
        } else {
            try {
                result = await tool.execute(toolCall.arguments);
            } catch (err) {
                result = `error: ${err instanceof Error ? err.message : String(err)}`;
            }
        }
        if (this.maxToolResultChars !== undefined && result.length > this.maxToolResultChars) {
            return result.slice(0, Math.max(0, this.maxToolResultChars - TRUNCATED_MARK.length)) + TRUNCATED_MARK;
        }
        return result;
    }

    /** hooks 纯观测：回调异常捕获并 warn 隔离，不向循环穿透。 */
    private fireHook(fn: () => void): void {
        try {
            fn();
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger?.warn(`[AgentLoop] hook error: ${message}`);
        }
    }
}
