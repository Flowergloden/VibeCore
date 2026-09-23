/** 配置错误（如密钥缺失）。message 只含环境变量名等非机密信息，绝不包含密钥内容。 */
export class ConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ConfigError';
    }
}

/**
 * API 密钥来源接口。新增来源（本地未跟踪文件、C++ 桥下发等）实现同一接口即可，
 * 客户端与 agent loop 代码零改动。
 */
export interface SecretProvider {
    getApiKey(): string;
}

/** 环境变量名：VR_LLM_API_KEY。 */
export const API_KEY_ENV_VAR = 'VR_LLM_API_KEY';

/** 首个 SecretProvider 实现：从环境变量 VR_LLM_API_KEY 读取。缺失或为空时抛 ConfigError。 */
export class EnvSecretProvider implements SecretProvider {
    getApiKey(): string {
        // Puerts V8 无 process：typeof 守卫避免运行期崩溃；桥实现由 C++ 下发同一接口。
        const value = typeof process !== 'undefined' ? process.env[API_KEY_ENV_VAR] : undefined;
        if (value === undefined || value === '') {
            throw new ConfigError(`missing required environment variable ${API_KEY_ENV_VAR}`);
        }
        return value;
    }
}

/** 密钥解析入口：显式实现优先，否则用环境变量实现；不静默回退到其他来源。 */
export function resolveSecretProvider(explicit?: SecretProvider): SecretProvider {
    return explicit ?? new EnvSecretProvider();
}