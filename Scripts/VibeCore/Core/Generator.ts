import { ChatMessage } from './Chat';
import { AssembleParts, ContextAssembler, DefaultContextAssembler } from './ContextAssembler';
import { CompressionStrategy, NoCompression } from './Compression';
import { CharTokenEstimator, ContextBudget } from './TokenBudget';
import { GeneratorContext, ModelCallParams } from './types';
import { Prompts } from '../Generated/Prompts';

export interface Generator<TInput, TOutput> {
    readonly name: string;
    generate(input: TInput, context: GeneratorContext): Promise<TOutput>;
}

export abstract class BaseGenerator<TInput, TOutput> implements Generator<TInput, TOutput> {
    abstract readonly name: string;

    abstract generate(input: TInput, context: GeneratorContext): Promise<TOutput>;

    /** 提示词在 `Prompts` 映射中的 key。未设置时 `loadPrompt` 抛错。 */
    protected readonly promptKey?: string;

    /**
     * 从 `Generated/Prompts` 加载提示词。
     * key 缺失（未设置或映射中不存在）时抛错，错误信息含 key 名。
     */
    protected loadPrompt(): string {
        const key = this.promptKey;
        if (key === undefined) {
            throw new Error('loadPrompt: promptKey is not set');
        }
        const prompt = Prompts[key];
        if (prompt === undefined) {
            throw new Error(`loadPrompt: prompt key "${key}" not found in Prompts`);
        }
        return prompt;
    }

    /** 每 generator 默认模型调用参数，与 `chat` 的 overrides 合并（overrides 优先）。 */
    protected readonly defaultParams: ModelCallParams = {};

    /** 上下文预算。设置后 `chat` 会先经 `compression` 压缩至预算内。 */
    protected readonly budget?: ContextBudget;

    /** 压缩策略。默认直通（不压缩）。 */
    protected readonly compression: CompressionStrategy = new NoCompression();

    /** 上下文组装器。默认 SystemPrompt-Tools-History-UserPrompt 顺序。 */
    protected readonly assembler: ContextAssembler = new DefaultContextAssembler();

    /**
     * 组装 → 压缩 → 调用 LLM 的完整链路。
     * @param parts 上下文组装输入
     * @param context generator 上下文（llmClient / logger / abortSignal）
     * @param overrides 本次调用的参数覆盖（优先于 defaultParams）
     * @returns LLM 响应文本
     */
    protected async chat(
        parts: AssembleParts,
        context: GeneratorContext,
        overrides?: ModelCallParams,
    ): Promise<string> {
        let messages: ChatMessage[] = this.assembler.assemble(parts);

        if (this.budget !== undefined) {
            messages = await this.compression.compress(
                messages,
                this.budget,
                new CharTokenEstimator(),
                context,
            );
        }

        const merged: ModelCallParams = { ...this.defaultParams, ...overrides };
        const response = await context.llmClient.complete(
            {
                messages,
                ...merged,
                responseFormat:
                    merged.responseFormat === undefined
                        ? undefined
                        : { type: merged.responseFormat },
            },
            context.abortSignal,
        );
        return response.text;
    }

    protected log(context: GeneratorContext, message: string): void {
        context.logger?.log(`[${this.name}] ${message}`);
    }

    protected warn(context: GeneratorContext, message: string): void {
        context.logger?.warn(`[${this.name}] ${message}`);
    }

    protected error(context: GeneratorContext, message: string): void {
        context.logger?.error(`[${this.name}] ${message}`);
    }
}
