import { GeneratorLogger, ToolDefinition } from '../Core/types';

/** 注册进 agent 循环的工具：定义 + 执行函数（输入参数 JSON 字符串，输出结果字符串）。 */
export interface AgentTool {
    definition: ToolDefinition;
    execute(argsJson: string): Promise<string> | string;
}

export interface AgentLoopOptions {
    /** 最大迭代次数（每次 LLM 请求计 1 次），默认 10。 */
    maxIterations?: number;
    /** 调用方中止信号：透传给 LLM 请求，并在每次迭代开头检查。 */
    signal?: AbortSignal;
    /** 可选日志。 */
    logger?: GeneratorLogger;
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