import { ChatMessage, ToolCall } from '../Core/Chat';
import { GeneratorLogger, LLMClient, LLMRequestError } from '../Core/types';
import { ToolRegistry } from './ToolRegistry';
import { AgentLoopOptions, MaxIterationsError } from './types';

/**
 * 最小 agent 循环：以一次用户目标为输入，驱动 LLM 反复决策并执行工具，
 * 直到模型给出纯文本答复。仅依赖 LLMClient 接口，传输层可替换。
 *
 * 循环体：messages 初值 [system?, user(goal)] → complete({messages, tools}, signal)
 * → 响应含 toolCalls 则逐条串行执行（未知工具/执行异常 → 错误文本 tool 消息）并继续；
 * 纯文本 → return。处理完第 maxIterations 次响应仍含 toolCalls → 抛 MaxIterationsError。
 */
export class AgentLoop {
    private readonly maxIterations: number;
    private readonly signal?: AbortSignal;
    private readonly logger?: GeneratorLogger;

    constructor(
        private readonly llmClient: LLMClient,
        private readonly registry: ToolRegistry,
        options?: AgentLoopOptions,
    ) {
        this.maxIterations = options?.maxIterations ?? 10;
        this.signal = options?.signal;
        this.logger = options?.logger;
    }

    async run(goal: string, systemPrompt?: string): Promise<string> {
        const messages: ChatMessage[] = [];
        if (systemPrompt !== undefined) {
            messages.push({ role: 'system', content: systemPrompt });
        }
        messages.push({ role: 'user', content: goal });

        for (let iteration = 1; ; iteration++) {
            if (this.signal?.aborted) {
                throw new LLMRequestError('aborted', { retryable: false });
            }
            const response = await this.llmClient.complete(
                { messages, tools: this.registry.definitions() },
                this.signal,
            );
            if (response.toolCalls === undefined || response.toolCalls.length === 0) {
                return response.text;
            }
            messages.push({ role: 'assistant', content: response.text, toolCalls: response.toolCalls });
            for (const toolCall of response.toolCalls) {
                messages.push({
                    role: 'tool',
                    toolCallId: toolCall.id,
                    name: toolCall.name,
                    content: await this.executeTool(toolCall),
                });
            }
            if (iteration >= this.maxIterations) {
                this.logger?.warn(`agent loop reached maxIterations=${this.maxIterations}`);
                throw new MaxIterationsError(iteration);
            }
        }
    }

    /** 执行单个工具调用：未知工具名与执行异常都转成错误文本回传，不中断循环。 */
    private async executeTool(toolCall: ToolCall): Promise<string> {
        const tool = this.registry.get(toolCall.name);
        if (tool === undefined) {
            return `error: unknown tool "${toolCall.name}"`;
        }
        try {
            return await tool.execute(toolCall.arguments);
        } catch (err) {
            return `error: ${err instanceof Error ? err.message : String(err)}`;
        }
    }
}