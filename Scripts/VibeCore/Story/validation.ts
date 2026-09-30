import { ConfigError } from '../Config/SecretProvider';
import { Choice, StoryConfig, StoryDetails, StoryOutput } from './types';

/** 合法选项最少数量。 */
export const MIN_CHOICES = 2;

/** 最终响应 Schema 名（固定，不允许调用方覆盖）。 */
export const STORY_OUTPUT_SCHEMA_NAME = 'story_output';

/** 配置装配错误：发生在任何模型请求之前。 */
export class StoryConfigError extends ConfigError {
    constructor(message: string) {
        super(message);
        this.name = 'StoryConfigError';
    }
}

function requireNonBlank(value: unknown, label: string): string {
    if (typeof value !== 'string') {
        throw new StoryConfigError(`${label} must be a non-empty string`);
    }
    const trimmed = value.trim();
    if (trimmed === '') {
        throw new StoryConfigError(`${label} must be a non-empty string`);
    }
    return trimmed;
}

/** 校验故事配置；无效时抛 StoryConfigError。返回同一对象引用（不做隐式复制）。 */
export function validateStoryConfig(config: StoryConfig): StoryConfig {
    if (config === null || typeof config !== 'object') {
        throw new StoryConfigError('story config must be an object');
    }
    requireNonBlank(config.id, 'story.id');
    requireNonBlank(config.systemPrompt, 'story.systemPrompt');
    requireNonBlank(config.initialRequest, 'story.initialRequest');
    requireNonBlank(config.continuationRequest, 'story.continuationRequest');
    validateStoryDetails(config.story);
    if (config.params !== undefined && config.params !== null) {
        if (typeof config.params !== 'object') {
            throw new StoryConfigError('story.params must be an object');
        }
        if ((config.params as Record<string, unknown>).responseFormat !== undefined) {
            throw new StoryConfigError('story.params.responseFormat is not allowed; use outputMode instead');
        }
    }
    return config;
}

/** 校验故事基础信息。 */
export function validateStoryDetails(story: StoryDetails): void {
    if (story === null || typeof story !== 'object') {
        throw new StoryConfigError('story.story must be an object');
    }
    requireNonBlank(story.title, 'story.title');
    requireNonBlank(story.premise, 'story.premise');
    requireNonBlank(story.setting, 'story.setting');
    requireNonBlank(story.protagonist, 'story.protagonist');
    if (story.characters !== undefined) {
        if (!Array.isArray(story.characters)) {
            throw new StoryConfigError('story.characters must be an array');
        }
        for (const [index, character] of story.characters.entries()) {
            if (character === null || typeof character !== 'object') {
                throw new StoryConfigError(`story.characters[${index}] must be an object`);
            }
            requireNonBlank(character.name, `story.characters[${index}].name`);
            requireNonBlank(character.description, `story.characters[${index}].description`);
        }
    }
    requireStringArray(story.facts, 'story.facts');
    requireStringArray(story.constraints, 'story.constraints');
    if (story.style !== undefined) {
        requireNonBlank(story.style, 'story.style');
    }
}

function requireStringArray(value: unknown, label: string): void {
    if (value === undefined) {
        return;
    }
    if (!Array.isArray(value)) {
        throw new StoryConfigError(`${label} must be an array of non-empty strings`);
    }
    for (const [index, item] of value.entries()) {
        requireNonBlank(item, `${label}[${index}]`);
    }
}

/** 选项校验：至少两项、id 非空且唯一、txt 非空；失败返回错误文本，不抛异常。 */
export function validateChoices(value: unknown): { ok: true; choices: Choice[] } | { ok: false; error: string } {
    if (!Array.isArray(value)) {
        return { ok: false, error: 'choices must be an array' };
    }
    if (value.length < MIN_CHOICES) {
        return { ok: false, error: `choices must contain at least ${MIN_CHOICES} items` };
    }
    const seen = new Set<string>();
    const choices: Choice[] = [];
    for (let index = 0; index < value.length; index++) {
        const item = value[index] as Record<string, unknown> | null;
        if (item === null || typeof item !== 'object') {
            return { ok: false, error: `choices[${index}] must be an object` };
        }
        const id = item.id;
        const txt = item.txt;
        if (typeof id !== 'string' || id.trim() === '') {
            return { ok: false, error: `choices[${index}].id must be a non-empty string` };
        }
        if (seen.has(id)) {
            return { ok: false, error: `choices[${index}].id must be unique` };
        }
        seen.add(id);
        if (typeof txt !== 'string' || txt.trim() === '') {
            return { ok: false, error: `choices[${index}].txt must be a non-empty string` };
        }
        choices.push({ id, txt });
    }
    return { ok: true, choices };
}

/** 调用方选择校验：必须匹配上一轮实际选项的 id 与 txt。 */
export function validatePlayerChoice(
    choice: unknown,
    available: readonly Choice[],
): { ok: true; choice: Choice } | { ok: false; error: string } {
    if (choice === null || typeof choice !== 'object') {
        return { ok: false, error: 'playerChoice must be an object' };
    }
    const candidate = choice as Record<string, unknown>;
    if (typeof candidate.id !== 'string' || typeof candidate.txt !== 'string') {
        return { ok: false, error: 'playerChoice must contain string id and txt' };
    }
    const match = available.find((item) => item.id === candidate.id && item.txt === candidate.txt);
    if (match === undefined) {
        return { ok: false, error: `playerChoice id/txt does not match any available choice: ${candidate.id}` };
    }
    return { ok: true, choice: { id: match.id, txt: match.txt } };
}

/** 归一化句子：统一 CRLF/CR 与首尾空白；内容与顺序不变。 */
export function normalizeSentences(sentences: readonly string[]): string[] {
    return sentences.map((sentence) => sentence.replace(/\r\n?/g, '\n').trim());
}

/** 解析并校验最终剧情 JSON：只有 sentences 字段，非空字符串数组且逐句非空白。 */
export function parseStoryOutput(text: string): StoryOutput {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        throw new Error(`story output is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('story output must be a JSON object');
    }
    const keys = Object.keys(parsed as Record<string, unknown>);
    if (keys.length !== 1 || keys[0] !== 'sentences') {
        throw new Error('story output must contain exactly the "sentences" field');
    }
    const rawSentences = (parsed as { sentences?: unknown }).sentences;
    if (!Array.isArray(rawSentences) || rawSentences.length === 0) {
        throw new Error('story output.sentences must be a non-empty array');
    }
    const sentences: string[] = [];
    for (let index = 0; index < rawSentences.length; index++) {
        const sentence = rawSentences[index];
        if (typeof sentence !== 'string' || sentence.trim() === '') {
            throw new Error(`story output.sentences[${index}] must be a non-empty string`);
        }
        sentences.push(sentence);
    }
    return { sentences };
}

/** 校验模型给出的工具句子参数：非空字符串数组、逐句非空白。 */
export function validateToolSentences(value: unknown): { ok: true; sentences: string[] } | { ok: false; error: string } {
    if (!Array.isArray(value) || value.length === 0) {
        return { ok: false, error: 'sentences must be a non-empty array' };
    }
    const sentences: string[] = [];
    for (let index = 0; index < value.length; index++) {
        const sentence = value[index];
        if (typeof sentence !== 'string' || sentence.trim() === '') {
            return { ok: false, error: `sentences[${index}] must be a non-empty string` };
        }
        sentences.push(sentence);
    }
    return { ok: true, sentences };
}

/** 固定最终响应 Schema：根对象、required sentences、additionalProperties=false。 */
export function storyOutputJsonSchema(): { name: string; schema: Record<string, unknown>; strict: true } {
    return {
        name: STORY_OUTPUT_SCHEMA_NAME,
        schema: {
            type: 'object',
            properties: {
                sentences: {
                    type: 'array',
                    items: { type: 'string' },
                },
            },
            required: ['sentences'],
            additionalProperties: false,
        },
        strict: true,
    };
}

/** 工具参数 Schema：仅 sentences 与非空 request。 */
export function choiceToolParameters(): Record<string, unknown> {
    return {
        type: 'object',
        properties: {
            sentences: {
                type: 'array',
                items: { type: 'string' },
                description: '本轮已完成、且将作为最终输出的有序剧情句子',
            },
            request: {
                type: 'string',
                description: '希望围绕哪个决策点生成选项',
            },
        },
        required: ['sentences', 'request'],
        additionalProperties: false,
    };
}
