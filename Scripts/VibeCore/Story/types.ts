import type { GeneratorLogger, ModelCallParams } from '../Core/types';

/** 故事人物。 */
export interface StoryCharacter {
    name: string;
    description: string;
}

/** 故事基础信息：数据化保存，不写死为某一个测试故事。 */
export interface StoryDetails {
    title: string;
    premise: string;
    setting: string;
    protagonist: string;
    characters?: StoryCharacter[];
    facts?: string[];
    style?: string;
    constraints?: string[];
}

/** 故事配置：由调用方加载并传入，核心模块不依赖 fs/Node 专有加载逻辑。 */
export interface StoryConfig {
    id: string;
    systemPrompt: string;
    story: StoryDetails;
    initialRequest: string;
    continuationRequest: string;
    /** 模型采样默认值；不得携带 responseFormat，输出协议由运行模式控制。 */
    params?: ModelCallParams;
}

/** 选项与玩家选择共用的最小形状。 */
export interface Choice {
    id: string;
    txt: string;
}

export type PlayerChoice = Choice;

/** 最终剧情输出：仅有一个有序句子数组。 */
export interface StoryOutput {
    sentences: string[];
}

/** 已完成的一轮剧情，由调用方持有并显式提交。 */
export interface StoryTurn {
    /** 实际生效的请求（已解析默认值）。 */
    request: string;
    /** 推动该轮的上一轮玩家选择。 */
    playerChoice?: PlayerChoice;
    output: StoryOutput;
    /** 该轮实际生成、已暂存的合法选项。 */
    choices?: readonly Choice[];
}

/** StoryGenerator 的输入；历史由调用方维护，生成器不隐式修改。 */
export interface StoryInput {
    history: readonly StoryTurn[];
    request?: string;
    playerChoice?: PlayerChoice;
}

/** 传给 ChoiceGenerator 的可信上下文 + 模型提供的句子与选项请求。 */
export interface ChoiceGenerationInput {
    story: StoryDetails;
    history: readonly StoryTurn[];
    playerChoice?: PlayerChoice;
    turnRequest: string;
    sentences: readonly string[];
    request: string;
}

/** 选项生成接口：真实算法不在本期，可注入测试替身或未来实现。 */
export interface ChoiceGenerator {
    generate(input: ChoiceGenerationInput): Promise<readonly Choice[]>;
}

/** 输出协议模式：json_schema 默认，json_object 为显式兼容模式。 */
export type StoryOutputMode = 'json_schema' | 'json_object';

/** 模型采样参数；responseFormat 由输出模式控制，禁止调用方携带。 */
export type StoryModelParams = Omit<ModelCallParams, 'responseFormat'>;

/**
 * 门面运行配置（构造期或 run 级覆盖共用）。
 * 输出协议、消息、工具定义与 toolChoice 由 StoryGenerator 独占，不可通过本对象覆盖。
 */
export interface StoryRuntimeOptions {
    outputMode?: StoryOutputMode;
    maxIterations?: number;
    maxParseRetries?: number;
    maxToolResultChars?: number;
    /** 模型采样参数；不得携带 responseFormat。 */
    params?: StoryModelParams;
    signal?: AbortSignal;
    logger?: GeneratorLogger;
}

/** 构造期运行配置。 */
export type StoryGeneratorOptions = StoryRuntimeOptions;

/** run 级覆盖：与构造期配置同名合并，params 浅合并；输出协议仍由门面拥有。 */
export type StoryRunOverrides = StoryRuntimeOptions;

/** 每次 generate 独立的瞬时状态：执行额度 + 成功选项对应的句子快照。 */
export interface StoryGenerationState {
    consumed: boolean;
    boundSentences?: string[];
}

