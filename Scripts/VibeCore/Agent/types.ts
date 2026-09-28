import { ToolCall } from '../Core/Chat';
import { ContextAssembler } from '../Core/ContextAssembler';
import { CompressionStrategy } from '../Core/Compression';
import { ContextBudget } from '../Core/TokenBudget';
import {
    GeneratorLogger,
    LLMRequest,
    LLMResponse,
    LLMUsage,
    ModelCallParams,
    ToolChoice,
    ToolDefinition,
} from '../Core/types';

/** 注册进 agent 循环的工具：定义 + 执行函数（输入参数 JSON 字符串，输出结果字符串）。 */
export interface AgentTool {
    definition: ToolDefinition;
    execute(argsJson: string): Promise<string> | string;
}

/**
 * Agent 循环配置：构造时可确定的标量/文本/对象引用都放这里（可整体 JSON 化/工厂化）。
 * 需要逻辑的映射走派生钩子（buildParts/parseOutput），横切观测走 AgentLoopOptions.hooks。
 */
export interface AgentLoopConfig {
    /** 内联系统提示词，优先于 promptKey。 */
    systemPrompt?: string;
    /** 提示词在 Generated/Prompts 映射中的 key；映射中不存在时构造抛错。 */
    promptKey?: string;
    /** 每轮模型调用默认参数；run 的 overrides 优先于此。 */
    params?: ModelCallParams;
    /** JSON Schema 结构化输出；配置后必须重写 parseOutput（否则首次收敛抛错）。 */
    responseJsonSchema?: LLMRequest['responseJsonSchema'];
    /** 工具调用策略；缺省不发送 tool_choice。 */
    toolChoice?: ToolChoice;
    /** 供应商扩展字段逃生舱：最后合并进请求 body，键冲突优先。 */
    extraBody?: Record<string, unknown>;
    /** 最大迭代次数（每次 LLM 请求计 1 次），默认 10。 */
    maxIterations?: number;
    /** 输出解析失败的最大回喂次数，默认 2；超限抛 OutputParseError。 */
    maxParseRetries?: number;
    /** 工具结果字符上限（含截断标记）；缺省不截断。 */
    maxToolResultChars?: number;
    /** 上下文组装器，默认 DefaultContextAssembler。 */
    assembler?: ContextAssembler;
    /** 上下文预算；配置后每轮请求前压缩，压缩后仍超限抛 ContextBudgetError。 */
    budget?: ContextBudget;
    /** 压缩策略，默认 NoCompression（配置 budget 时建议提供）。 */
    compression?: CompressionStrategy;
}

/** 观测钩子：纯观测，回调异常被捕获并 warn 隔离，不中断循环。 */
export interface AgentHooks {
    /** 每轮迭代开始（LLM 请求前），iteration 从 1 起。 */
    onIterationStart?(iteration: number): void;
    /** 每轮 LLM 响应到达。 */
    onResponse?(iteration: number, response: LLMResponse): void;
    /** 单个工具调用执行完成（result 为回传给模型的最终文本，含截断）。 */
    onToolCall?(toolCall: ToolCall, result: string): void;
}

export interface AgentLoopOptions {
    /** 调用方中止信号：透传给 LLM 请求，并在每次迭代开头检查。 */
    signal?: AbortSignal;
    /** 可选日志。 */
    logger?: GeneratorLogger;
    /** 可选观测钩子。 */
    hooks?: AgentHooks;
}

/** 运行结果：输出 + 已达成的迭代次数 + 逐轮聚合用量（供应商缺省 usage 的轮次跳过，不填 0）。 */
export interface AgentResult<TOutput> {
    output: TOutput;
    iterations: number;
    usage: LLMUsage;
}

/** 达到迭代上限仍未收敛时抛出；iterations 为已达成的迭代次数。 */
export class MaxIterationsError extends Error {
    readonly iterations: number;

    constructor(iterations: number) {
        super(`agent loop exceeded max iterations (${iterations})`);
        this.name = 'MaxIterationsError';
        this.iterations = iterations;
    }
}

/** 输出解析回喂达到上限时抛出；errors 为各次解析错误的原始信息。 */
export class OutputParseError extends Error {
    readonly errors: string[];

    constructor(errors: string[]) {
        super(`agent loop output parse failed after ${errors.length} attempt(s): ${errors[errors.length - 1] ?? ''}`);
        this.name = 'OutputParseError';
        this.errors = errors;
    }
}

/** 压缩后仍超上下文预算时抛出（fail fast，不发起该次请求）。 */
export class ContextBudgetError extends Error {
    readonly estimatedTokens: number;
    readonly limitTokens: number;

    constructor(estimatedTokens: number, limitTokens: number) {
        super(`agent loop context over budget after compression: estimated ${estimatedTokens} > limit ${limitTokens}`);
        this.name = 'ContextBudgetError';
        this.estimatedTokens = estimatedTokens;
        this.limitTokens = limitTokens;
    }
}
