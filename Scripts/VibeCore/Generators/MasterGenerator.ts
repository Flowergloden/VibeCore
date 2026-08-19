import { BaseGenerator } from '../Core/Generator';
import { GeneratorContext } from '../Core/types';
import { GeneratorRegistry } from '../Core/Registry';

/** 主 generator 输入：指定子 generator 名与其参数。 */
export interface MasterInput {
    generator: string;
    params: Record<string, unknown>;
}

/** 主 generator 输出：包装子 generator 名与其产出。 */
export interface MasterOutput {
    generator: string;
    output: unknown;
}

/**
 * 主 generator 调度器。
 *
 * 自身也是 generator：按 `input.generator` 从注册表创建子 generator，
 * 并把 `input.params` 委托给子 generator 的 `generate`。不调 LLM，纯委托。
 */
export class MasterGenerator extends BaseGenerator<MasterInput, MasterOutput> {
    readonly name = 'MasterGenerator';

    /**
     * @param registry 生成器注册表，`generate` 时按名创建子 generator
     */
    constructor(private readonly registry: GeneratorRegistry) {
        super();
    }

    /**
     * 委托调度：创建子 generator 并转发参数。
     * @param input 目标 generator 名与参数
     * @param context generator 上下文（透传给子 generator）
     * @returns `{ generator, output }` 包装
     * @throws 未注册名时抛错（由 registry 保证，错误信息含可用列表）
     */
    async generate(input: MasterInput, context: GeneratorContext): Promise<MasterOutput> {
        const sub = this.registry.create(input.generator);
        const output = await sub.generate(input.params, context);
        return { generator: input.generator, output };
    }
}