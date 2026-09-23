import { buildOpenAIBody } from '../Core/OpenAIWire';
import { PROVIDER_DEFAULTS, resolveProviderConfig } from './ProviderConfig';
import { API_KEY_ENV_VAR, ConfigError, EnvSecretProvider, resolveSecretProvider } from './SecretProvider';

describe('resolveProviderConfig', () => {
    it('fills documented built-in defaults when cfg is omitted', () => {
        const resolved = resolveProviderConfig();
        expect(resolved.baseUrl).toBe('https://api.kimi.com/coding/v1');
        expect(resolved.model).toBe(PROVIDER_DEFAULTS.model);
        expect(resolved.timeoutSeconds).toBe(30);
        expect(resolved.maxRetries).toBe(2);
        expect(resolved.defaults).toEqual({});
    });

    it('overrides defaults with explicit values and maps defaults field-by-field', () => {
        const resolved = resolveProviderConfig({
            baseUrl: 'https://api.deepseek.com/v1',
            model: 'deepseek-chat',
            timeoutSeconds: 60,
            maxRetries: 0,
            defaults: { temperature: 0.7, topP: 0.9, maxTokens: 128 },
        });
        expect(resolved.baseUrl).toBe('https://api.deepseek.com/v1');
        expect(resolved.model).toBe('deepseek-chat');
        expect(resolved.timeoutSeconds).toBe(60);
        expect(resolved.maxRetries).toBe(0);
        expect(resolved.defaults).toEqual({ temperature: 0.7, topP: 0.9, maxTokens: 128 });
    });

    it('drops unknown keys instead of spreading them into the resolved config', () => {
        const withTypo = { baseUrl: 'https://x.example.com/v1', typoKey: 'oops' } as never;
        const resolved = resolveProviderConfig(withTypo);
        expect(resolved.baseUrl).toBe('https://x.example.com/v1');
        expect('typoKey' in resolved).toBe(false);

        const defaultsWithTypo = { defaults: { temperature: 0.5, wrongKey: 1 } as never };
        const resolved2 = resolveProviderConfig(defaultsWithTypo);
        expect(resolved2.defaults).toEqual({ temperature: 0.5 });
    });

    it('request-level explicit params win over config defaults (temperature 0 beats 0.7)', () => {
        const resolved = resolveProviderConfig({ model: 'deepseek-chat', defaults: { temperature: 0.7 } });
        const body = buildOpenAIBody(
            { messages: [{ role: 'user', content: 'hi' }], temperature: 0 },
            [{ role: 'user', content: 'hi' }],
            resolved.defaults,
            resolved.model,
        );
        expect(body.model).toBe('deepseek-chat');
        expect(body.temperature).toBe(0);
    });
});

describe('EnvSecretProvider', () => {
    const saved = process.env[API_KEY_ENV_VAR];

    afterEach(() => {
        if (saved === undefined) {
            delete process.env[API_KEY_ENV_VAR];
        } else {
            process.env[API_KEY_ENV_VAR] = saved;
        }
    });

    it('returns the key from VR_LLM_API_KEY when set and non-empty', () => {
        process.env[API_KEY_ENV_VAR] = 'sk-test-value';
        expect(new EnvSecretProvider().getApiKey()).toBe('sk-test-value');
    });

    it('throws a ConfigError naming VR_LLM_API_KEY when the variable is missing', () => {
        delete process.env[API_KEY_ENV_VAR];
        let caught: unknown;
        try {
            new EnvSecretProvider().getApiKey();
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(ConfigError);
        expect((caught as Error).message).toContain(API_KEY_ENV_VAR);
    });

    it('throws when the variable is an empty string and never leaks key material', () => {
        process.env[API_KEY_ENV_VAR] = '';
        expect(() => new EnvSecretProvider().getApiKey()).toThrowError(
            expect.objectContaining({ name: 'ConfigError', message: expect.stringContaining(API_KEY_ENV_VAR) }),
        );
    });
});

describe('resolveSecretProvider', () => {
    it('prefers an explicit provider and defaults to EnvSecretProvider', () => {
        const explicit = { getApiKey: () => 'explicit-key' };
        expect(resolveSecretProvider(explicit)).toBe(explicit);
        expect(resolveSecretProvider()).toBeInstanceOf(EnvSecretProvider);
    });
});