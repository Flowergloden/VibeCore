import { AgentLoop } from '../Agent/AgentLoop';
import { ToolRegistry } from '../Agent/ToolRegistry';
import { AgentResult } from '../Agent/types';
import { ChatMessage } from '../Core/Chat';
import { AssembleParts } from '../Core/ContextAssembler';
import { GeneratorLogger, LLMClient, ModelCallParams } from '../Core/types';
import { createChoiceTool } from './ChoiceTool';
import {
    Choice,
    ChoiceGenerator,
    PlayerChoice,
    StoryConfig,
    StoryGenerationState,
    StoryInput,
    StoryModelParams,
    StoryOutput,
    StoryRuntimeOptions,
    StoryTurn,
} from './types';
import { normalizeSentences, parseStoryOutput, storyOutputJsonSchema, validateStoryConfig } from './validation';

/**
 * 内部剧情 agent：薄派生 AgentLoop<StoryInput, StoryOutput>，只负责 buildParts 与 parseOutput。
 * 输出协议、工具定义与 toolChoice 由本类独占；调用方无法通过 run 覆盖。
 */
class StoryAgent extends AgentLoop<StoryInput, StoryOutput> {
    constructor(
        llmClient: LLMClient,
        registry: ToolRegistry,
        private readonly storyConfig: StoryConfig,
        private readonly generationState: StoryGenerationState,
        options: { signal?: AbortSignal; logger?: GeneratorLogger },
        loopConfig: {
            outputMode: 'json_schema' | 'json_object';
            params?: StoryModelParams;
            maxIterations?: number;
            maxParseRetries?: number;
            maxToolResultChars?: number;
        },
    ) {
        const params: ModelCallParams = { ...(loopConfig.params ?? {}) };
        if (loopConfig.outputMode === 'json_object') {
            params.responseFormat = 'json_object';
        }
        super(
            llmClient,
            registry,
            {
                systemPrompt: buildSystemPrompt(storyConfig),
                params,
                ...(loopConfig.outputMode === 'json_schema'
                    ? { responseJsonSchema: storyOutputJsonSchema() }
                    : {}),
                toolChoice: 'auto',
                ...(loopConfig.maxIterations !== undefined ? { maxIterations: loopConfig.maxIterations } : {}),
                ...(loopConfig.maxParseRetries !== undefined
                    ? { maxParseRetries: loopConfig.maxParseRetries }
                    : {}),
                ...(loopConfig.maxToolResultChars !== undefined
                    ? { maxToolResultChars: loopConfig.maxToolResultChars }
                    : {}),
            },
            options,
        );
    }

    protected buildParts(input: StoryInput): AssembleParts {
        return {
            systemPrompt: buildSystemPrompt(this.storyConfig),
            history: buildHistoryMessages(input.history),
            userPrompt: buildUserPrompt(this.storyConfig, input, this.generationState.boundSentences),
        };
    }

    protected parseOutput(text: string): StoryOutput {
        const output = parseStoryOutput(text);
        if (this.generationState.boundSentences !== undefined) {
            const expected = this.generationState.boundSentences;
            const actual = normalizeSentences(output.sentences);
            if (actual.length !== expected.length || actual.some((sentence, index) => sentence !== expected[index])) {
                throw new Error('story output sentences do not match the sentences used to generate choices');
            }
        }
        return output;
    }
}

/**
 * 剧情生成门面：持有只读配置与依赖，每次 generate 创建独立的 registry、门禁和内部 agent。
 * 选项副作用经返回结果上的 choices 交给调用方，不进入 StoryOutput 对象。
 */
export class StoryGenerator {
    private readonly storyConfig: StoryConfig;
    private readonly generationOptions: StoryRuntimeOptions;

    constructor(
        config: StoryConfig,
        private readonly llmClient: LLMClient,
        private readonly choiceGenerator: ChoiceGenerator,
        options: StoryRuntimeOptions = {},
    ) {
        this.storyConfig = validateStoryConfig(config);
        if (choiceGenerator === null || choiceGenerator === undefined) {
            throw new Error('StoryGenerator requires a ChoiceGenerator; real generator is not implemented yet');
        }
        this.generationOptions = normalizeRuntimeOptions(options);
    }

    async generate(input: StoryInput, overrides: StoryRuntimeOptions = {}): Promise<AgentResult<StoryOutput> & { choices?: Choice[] }> {
        const runtime = mergeRuntimeOptions(this.generationOptions, overrides);
        const history = validateHistoryInput(input);
        const turnRequest = resolveTurnRequest(this.storyConfig, history, input.request);
        assertPlayerChoiceIsValid(input.playerChoice, history);

        const state: StoryGenerationState = { consumed: false };
        const choiceTool = createChoiceTool(this.choiceGenerator, this.storyConfig, input, turnRequest, state);
        const registry = new ToolRegistry();
        registry.register(choiceTool.tool);

        const loopParams: StoryModelParams = { ...(this.storyConfig.params ?? {}), ...(runtime.params ?? {}) };
        const agent = new StoryAgent(
            this.llmClient,
            registry,
            this.storyConfig,
            state,
            {
                ...(runtime.signal !== undefined ? { signal: runtime.signal } : {}),
                ...(runtime.logger !== undefined ? { logger: runtime.logger } : {}),
            },
            {
                outputMode: runtime.outputMode ?? 'json_schema',
                params: loopParams,
                ...(runtime.maxIterations !== undefined ? { maxIterations: runtime.maxIterations } : {}),
                ...(runtime.maxParseRetries !== undefined ? { maxParseRetries: runtime.maxParseRetries } : {}),
                ...(runtime.maxToolResultChars !== undefined
                    ? { maxToolResultChars: runtime.maxToolResultChars }
                    : {}),
            },
        );

        const result = await agent.run(input);
        const pendingChoices = choiceTool.takePendingChoices();
        return pendingChoices !== null ? { ...result, choices: pendingChoices } : result;
    }
}

/** 普通化运行配置：仅接受白名单键；responseFormat 混入 params 时明确报错。 */
function normalizeRuntimeOptions(options: StoryRuntimeOptions): StoryRuntimeOptions {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('StoryGenerator options must be an object');
    }
    const raw = options as Record<string, unknown>;
    for (const key of Object.keys(raw)) {
        if (!KNOWN_RUNTIME_KEYS.has(key)) {
            throw new Error(`StoryGenerator option "${key}" is not allowed`);
        }
    }
    if (raw.outputMode !== undefined && raw.outputMode !== 'json_schema' && raw.outputMode !== 'json_object') {
        throw new Error('StoryGenerator outputMode must be "json_schema" or "json_object"');
    }
    if (raw.params !== undefined) {
        const params = raw.params as Record<string, unknown>;
        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
            throw new Error('StoryGenerator params must be an object');
        }
        for (const key of Object.keys(params)) {
            if (PROTOCOL_PARAM_KEYS.has(key)) {
                throw new Error(`StoryGenerator params."${key}" is not allowed; output protocol is owned by StoryGenerator`);
            }
        }
    }
    return options;
}

/** 构造期与 run 级合并：同名标量以 overrides 优先，params 浅合并。 */
function mergeRuntimeOptions(base: StoryRuntimeOptions, overrides: StoryRuntimeOptions): StoryRuntimeOptions {
    normalizeRuntimeOptions(overrides);
    const mergedParams = { ...(base.params ?? {}), ...(overrides.params ?? {}) };
    const merged: StoryRuntimeOptions = {
        ...base,
        ...overrides,
        ...(Object.keys(mergedParams).length > 0 ? { params: mergedParams } : {}),
    };
    return merged;
}

const KNOWN_RUNTIME_KEYS = new Set([
    'outputMode',
    'maxIterations',
    'maxParseRetries',
    'maxToolResultChars',
    'params',
    'signal',
    'logger',
]);

const PROTOCOL_PARAM_KEYS = new Set([
    'responseFormat',
    'responseJsonSchema',
    'messages',
    'tools',
    'tool_choice',
    'toolChoice',
    'stream',
    'extraBody',
]);

/** 显式非空请求优先；未提供时按历史是否为空选择开篇/续写默认请求。 */
function resolveTurnRequest(config: StoryConfig, history: readonly StoryTurn[], request?: string): string {
    if (request !== undefined) {
        if (typeof request !== 'string' || request.trim() === '') {
            throw new Error('StoryInput.request must be a non-empty string when provided');
        }
        return request;
    }
    return history.length === 0 ? config.initialRequest : config.continuationRequest;
}

function validateHistoryInput(input: StoryInput): readonly StoryTurn[] {
    if (input === null || typeof input !== 'object') {
        throw new Error('StoryInput must be an object');
    }
    if (!Array.isArray(input.history)) {
        throw new Error('StoryInput.history must be an array');
    }
    return input.history;
}

function assertPlayerChoiceIsValid(playerChoice: PlayerChoice | undefined, history: readonly StoryTurn[]): void {
    if (playerChoice === undefined) {
        return;
    }
    if (history.length === 0) {
        throw new Error('playerChoice cannot be provided without a previous story turn');
    }
    const previous = history[history.length - 1];
    if (previous.choices === undefined || previous.choices.length === 0) {
        throw new Error('playerChoice cannot be provided when the previous turn has no choices');
    }
    if (!previous.choices.some((item) => item.id === playerChoice.id && item.txt === playerChoice.txt)) {
        throw new Error(`playerChoice id/txt does not match the previous turn choices: ${playerChoice.id}`);
    }
    if (playerChoice.id.trim() === '' || playerChoice.txt.trim() === '') {
        throw new Error('playerChoice must contain non-empty id and txt');
    }
}

function buildSystemPrompt(config: StoryConfig): string {
    const story = config.story;
    const lines: string[] = [
        config.systemPrompt,
        '',
        '[剧情输出协议]',
        '最终答复必须是一个 JSON 对象，且只能包含一个字段 sentences。',
        'sentences 必须是非空字符串数组，每个元素是一句可直接展示的剧情文本，数组顺序即展示顺序。',
        '不要输出 XML、Markdown 代码围栏或 JSON 之外的任何解释文字。',
        '',
        '[选项协议]',
        '你需要自行判断本轮是否到达需要玩家决策的节点。需要时，先写好本轮有序句子，再调用 generate_choices，'
        + '参数只包含该 sentences 与选项 request；不需要时可直接输出最终 JSON。',
        '每次剧情生成最多成功生成一组选项；若工具返回错误，请不要重复调用，按错误提示收敛。',
        '不得在当前轮替玩家作出选择；选项留给下一轮。',
        '',
        '[故事设定]',
        `标题: ${story.title}`,
        `前提: ${story.premise}`,
        `场景: ${story.setting}`,
        `主角: ${story.protagonist}`,
    ];
    if (story.characters !== undefined && story.characters.length > 0) {
        lines.push('人物:');
        for (const character of story.characters) {
            lines.push(`- ${character.name}: ${character.description}`);
        }
    }
    if (story.facts !== undefined && story.facts.length > 0) {
        lines.push('既定事实:');
        for (const fact of story.facts) {
            lines.push(`- ${fact}`);
        }
    }
    if (story.style !== undefined) {
        lines.push(`风格: ${story.style}`);
    }
    if (story.constraints !== undefined && story.constraints.length > 0) {
        lines.push('约束:');
        for (const constraint of story.constraints) {
            lines.push(`- ${constraint}`);
        }
    }
    return lines.join('\n');
}

function buildHistoryMessages(history: readonly StoryTurn[]): ChatMessage[] {
    const messages: ChatMessage[] = [];
    for (const turn of history) {
        const userParts = [`请求: ${turn.request}`];
        if (turn.playerChoice !== undefined) {
            userParts.push(`玩家选择: ${JSON.stringify(turn.playerChoice)}`);
        }
        messages.push({ role: 'user', content: userParts.join('\n') });
        const assistant: Record<string, unknown> = { sentences: turn.output.sentences };
        if (turn.choices !== undefined && turn.choices.length > 0) {
            assistant.generatedChoices = turn.choices;
        }
        messages.push({ role: 'assistant', content: JSON.stringify(assistant) });
    }
    return messages;
}

function buildUserPrompt(
    config: StoryConfig,
    input: StoryInput,
    boundSentences: readonly string[] | undefined,
): string {
    const turnRequest = resolveTurnRequest(config, input.history, input.request);
    const lines: string[] = ['[本轮请求]', turnRequest];
    if (input.playerChoice !== undefined) {
        lines.push('[上一轮玩家选择]');
        lines.push(JSON.stringify(input.playerChoice));
        lines.push('必须延续该选择造成的后果，不能重写开篇或忽略选择。');
    }
    if (boundSentences !== undefined) {
        lines.push('[正文绑定]');
        lines.push(
            '已成功为本轮生成选项，最终 sentences 必须与以下有序句子内容一致（允许首尾空白与换行形式差异）：',
        );
        lines.push(JSON.stringify(boundSentences));
    }
    return lines.join('\n');
}



