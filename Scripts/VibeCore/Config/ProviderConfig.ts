import { ModelCallParams } from '../Core/types';

/**
 * LLM 供应商连接配置（非机密项）。temperature/topP/maxTokens 等模型默认参数放在 defaults；
 * API 密钥不经此处，由 SecretProvider 解析。
 */
export interface ProviderConfig {
    /** OpenAI 兼容端点，默认 https://api.kimi.com/coding/v1。 */
    baseUrl?: string;
    /** 默认模型。 */
    model?: string;
    /** 模型调用默认参数（请求级显式值优先）。 */
    defaults?: ModelCallParams;
    /** 单次请求超时秒数，默认 30。 */
    timeoutSeconds?: number;
    /** 失败重试次数，默认 2。 */
    maxRetries?: number;
}

/** 解析完成的供应商配置：所有内建默认值已填充。 */
export interface ResolvedProviderConfig {
    baseUrl: string;
    model: string;
    defaults: ModelCallParams;
    timeoutSeconds: number;
    maxRetries: number;
}

/** 文档化的内建默认值。 */
export const PROVIDER_DEFAULTS = {
    baseUrl: 'https://api.kimi.com/coding/v1',
    model: 'k3-256k',
    timeoutSeconds: 30,
    maxRetries: 2,
} as const;

/**
 * 填充内建默认值并显式逐字段映射 cfg.defaults（禁止 spread：未知键不得混入解析结果）。
 * 请求级显式参数的优先级由 LLMClient（buildOpenAIBody）在发送时合并。
 */
export function resolveProviderConfig(cfg?: ProviderConfig): ResolvedProviderConfig {
    const defaults: ModelCallParams = {};
    const inDefaults = cfg?.defaults;
    if (inDefaults !== undefined) {
        if (inDefaults.temperature !== undefined) {
            defaults.temperature = inDefaults.temperature;
        }
        if (inDefaults.topP !== undefined) {
            defaults.topP = inDefaults.topP;
        }
        if (inDefaults.maxTokens !== undefined) {
            defaults.maxTokens = inDefaults.maxTokens;
        }
        if (inDefaults.model !== undefined) {
            defaults.model = inDefaults.model;
        }
        if (inDefaults.stopSequences !== undefined) {
            defaults.stopSequences = inDefaults.stopSequences;
        }
        if (inDefaults.responseFormat !== undefined) {
            defaults.responseFormat = inDefaults.responseFormat;
        }
    }
    return {
        baseUrl: cfg?.baseUrl ?? PROVIDER_DEFAULTS.baseUrl,
        model: cfg?.model ?? PROVIDER_DEFAULTS.model,
        defaults,
        timeoutSeconds: cfg?.timeoutSeconds ?? PROVIDER_DEFAULTS.timeoutSeconds,
        maxRetries: cfg?.maxRetries ?? PROVIDER_DEFAULTS.maxRetries,
    };
}