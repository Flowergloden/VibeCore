import "./index";
import type {DialogueRequestContext, LLMClient} from './';
import {
    DialogueGenerator,
    DialogueManager,
    MockLLMClient,
    OpenAICompatibleClient,
    toWireFragment,
    VRLLMBridge,
} from './';
import {argv} from 'puerts';

interface VRDialogue {
    OnDialogueResult: {
        Add(callback: (broadcastJson: string) => void | Promise<void>): void;
    };
    OnDialogueSessionTerminated: {
        Add(callback: (sessionId: string) => void): void;
    };
    ProvideResult(handleId: number, fragmentJson: string): void;
}

/** 平铺 camelCase 配置键（todo 3 C++ 桥契约）。 */
interface VRLLMConfigJson {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    defaultTemperature?: number;
    defaultTopP?: number;
    defaultMaxTokens?: number;
    timeoutSeconds?: number;
    maxRetries?: number;
}

const MOCK_FIXTURES: string[] = [
    '{"lines":[{"speaker":"NPC","text":"Hello"}],"mode":"normal"}',
    '{"lines":[{"speaker":"NPC","text":"What now?"}],"mode":"choice","choice":{"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}}',
    '{"lines":[{"speaker":"NPC","text":"Goodbye"}],"mode":"end"}',
];

function createLLMClient(): LLMClient {
    const VRLLM = argv.getByName('VRLLM') as unknown as (VRLLMBridge & { GetLLMConfigJson(): string }) | undefined;
    if (!VRLLM) {
        console.warn('VRLLM not found in argv, using MockLLMClient');
        return new MockLLMClient(MOCK_FIXTURES);
    }

    const cfg = JSON.parse(VRLLM.GetLLMConfigJson()) as VRLLMConfigJson;
    if (typeof cfg.apiKey !== 'string' || cfg.apiKey.length === 0) {
        console.warn('VRLLM apiKey empty, using MockLLMClient');
        return new MockLLMClient(MOCK_FIXTURES);
    }

    // 显式映射，禁止直接 spread cfg（Metis 评审）。
    return new OpenAICompatibleClient({
        bridge: VRLLM,
        baseUrl: cfg.baseUrl ?? 'https://api.openai.com/v1',
        apiKey: cfg.apiKey,
        model: cfg.model ?? 'gpt-4o-mini',
        timeoutSeconds: cfg.timeoutSeconds ?? 30,
        maxRetries: cfg.maxRetries ?? 2,
        defaults: {
            temperature: cfg.defaultTemperature,
            topP: cfg.defaultTopP,
            maxTokens: cfg.defaultMaxTokens,
        },
    });
}

function main(): void {
    const VRDialogue = argv.getByName('VRDialogue') as unknown as VRDialogue | undefined;
    if (!VRDialogue) {
        console.warn("VRDialogue not found in argv");
        return;
    }

    const manager = new DialogueManager(new DialogueGenerator());

    const ctx = {
        llmClient: createLLMClient(),
        logger: console,
    };

    VRDialogue.OnDialogueResult.Add(async (broadcastJson: string) => {
        try {
            const parsed = JSON.parse(broadcastJson) as Record<string, unknown>;
            const handleId = (parsed.handleId ?? parsed.HandleId ?? -1) as number;
            const sessionId = (parsed.sessionId ?? parsed.SessionId ?? '') as string;
            const lastChoiceId = (parsed.lastChoiceId ?? parsed.LastChoiceId ?? '') as string;
            const req: DialogueRequestContext = {handleId, sessionId, lastChoiceId};
            const fragment = await manager.request(req, ctx);
            VRDialogue.ProvideResult(handleId, JSON.stringify(toWireFragment(fragment)));
        } catch (err) {
            console.error(`OnDialogueResult handler failed: ${String(err)}`);
        }
    });

    VRDialogue.OnDialogueSessionTerminated.Add((sessionId: string) => {
        manager.evict(sessionId);
    });

    console.log("VibeRPG Entry loaded");
}

main();
