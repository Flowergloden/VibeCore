import {DialogueFragment, DialogueGenerator} from './DialogueGenerator';
import {GeneratorContext, LLMClient, LLMRequest, LLMResponse, MockLLMClient} from '../Core';
import {DialogueManager, DialogueRequestContext, toWireFragment} from './DialogueManager';

/**
 * Spy LLM client that records every request message list and delegates the
 * actual response to a MockLLMClient cycling the provided fixture strings.
 */
class RecordingLLMClient implements LLMClient {
    readonly messages: Array<LLMRequest['messages']> = [];
    private readonly delegate: MockLLMClient;

    constructor(fixtures: string[]) {
        this.delegate = new MockLLMClient(fixtures);
    }

    async complete(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse> {
        this.messages.push(request.messages);
        return this.delegate.complete(request, signal);
    }
}

/** 拼接某次请求中全部 user 消息的 content，用于断言提示词内容。 */
function userContents(messages: LLMRequest['messages']): string {
    return (messages ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => m.content)
        .join('\n');
}

function makeGenCtx(client: LLMClient): GeneratorContext {
    return {llmClient: client};
}

function normalFragment(text: string): string {
    return JSON.stringify({
        mode: 'normal',
        lines: [{speaker: 'NPC', text}],
    });
}

function choiceFragment(text: string, options: { id: string; label: string }[]): string {
    return JSON.stringify({
        mode: 'choice',
        lines: [{speaker: 'NPC', text}],
        choice: {options},
        bHasChoice: true,
    });
}

function endFragment(text: string): string {
    return JSON.stringify({
        mode: 'end',
        lines: [{speaker: 'NPC', text}],
    });
}

describe('DialogueManager', () => {
    const generator = new DialogueGenerator();

    it('S1: history accumulates across normal turns and feeds prompt', async () => {
        const client = new RecordingLLMClient([
            normalFragment('TURN_ONE_TEXT'),
            normalFragment('TURN_TWO_TEXT'),
        ]);
        const manager = new DialogueManager(generator);
        const genCtx = makeGenCtx(client);

        const ctx1: DialogueRequestContext = {handleId: 1, sessionId: 's1', lastChoiceId: ''};
        await manager.request(ctx1, genCtx);
        expect(manager.getState('s1')?.history).toHaveLength(1);

        const ctx2: DialogueRequestContext = {handleId: 2, sessionId: 's1', lastChoiceId: ''};
        await manager.request(ctx2, genCtx);
        expect(manager.getState('s1')?.history).toHaveLength(2);

        // Second prompt must include the first turn's text (history is fed back).
        expect(userContents(client.messages[1])).toContain('TURN_ONE_TEXT');
    });

    it('S2: LastChoiceId applied on next turn then cleared', async () => {
        const client = new RecordingLLMClient([
            choiceFragment('Choose a path', [{id: 'a', label: 'A'}]),
            normalFragment('You went A'),
            normalFragment('Next beat'),
        ]);
        const manager = new DialogueManager(generator);
        const genCtx = makeGenCtx(client);

        const ctxA: DialogueRequestContext = {handleId: 1, sessionId: 's2', lastChoiceId: ''};
        await manager.request(ctxA, genCtx);

        const ctxB: DialogueRequestContext = {handleId: 2, sessionId: 's2', lastChoiceId: 'a'};
        await manager.request(ctxB, genCtx);
        expect(userContents(client.messages[1])).toContain('Last choice: a');
        expect(manager.getState('s2')?.lastChoiceId).toBe('');
        expect(manager.getState('s2')?.history.length).toBeGreaterThanOrEqual(2);

        const ctxC: DialogueRequestContext = {handleId: 3, sessionId: 's2', lastChoiceId: ''};
        await manager.request(ctxC, genCtx);
        expect(userContents(client.messages[2])).not.toContain('Last choice:');
    });

    it('S3: mode=end evicts session', async () => {
        const client = new RecordingLLMClient([
            normalFragment('opening'),
            endFragment('farewell'),
        ]);
        const manager = new DialogueManager(generator);
        const genCtx = makeGenCtx(client);

        const ctx1: DialogueRequestContext = {handleId: 1, sessionId: 's3', lastChoiceId: ''};
        await manager.request(ctx1, genCtx);

        const ctx2: DialogueRequestContext = {handleId: 2, sessionId: 's3', lastChoiceId: ''};
        const endFrag = await manager.request(ctx2, genCtx);
        expect(endFrag.mode).toBe('end');

        // Evicted AFTER the end fragment is returned.
        expect(manager.getState('s3')).toBeUndefined();

        // A later request on the same sessionId starts fresh.
        const ctx3: DialogueRequestContext = {handleId: 3, sessionId: 's3', lastChoiceId: ''};
        await manager.request(ctx3, genCtx);
        expect(manager.getState('s3')?.history).toHaveLength(1);
    });

    it('S4: evict is idempotent and clears orphan session', async () => {
        const client = new RecordingLLMClient([normalFragment('hi')]);
        const manager = new DialogueManager(generator);
        const genCtx = makeGenCtx(client);

        const ctx: DialogueRequestContext = {handleId: 1, sessionId: 's4', lastChoiceId: ''};
        await manager.request(ctx, genCtx);
        expect(manager.getState('s4')).toBeDefined();

        manager.evict('s4');
        expect(manager.getState('s4')).toBeUndefined();

        // Idempotent: evicting again must not throw.
        expect(() => manager.evict('s4')).not.toThrow();
        // Unknown id must not throw.
        expect(() => manager.evict('never-existed')).not.toThrow();
    });

    it('S5-wire: toWireFragment emits exact PascalCase keys', () => {
        const choiceFrag: DialogueFragment = {
            lines: [{speaker: 'NPC', text: 'hi'}],
            mode: 'choice',
            bHasChoice: true,
            choice: {options: [{id: 'a', label: 'A'}]},
        };
        const wire = toWireFragment(choiceFrag) as Record<string, unknown>;

        // Top-level PascalCase keys present.
        expect('Lines' in wire).toBe(true);
        expect('Mode' in wire).toBe(true);
        expect('bHasChoice' in wire).toBe(true);
        expect('Choice' in wire).toBe(true);

        // No camelCase keys leaked.
        expect('lines' in wire).toBe(false);
        expect('mode' in wire).toBe(false);
        expect('choice' in wire).toBe(false);

        const lines = wire.Lines as Array<Record<string, unknown>>;
        expect(lines[0]).toEqual({Speaker: 'NPC', Text: 'hi'});

        const choice = wire.Choice as Record<string, unknown>;
        const options = choice.Options as Array<Record<string, unknown>>;
        expect(options[0]).toEqual({Id: 'a', Label: 'A'});

        // Normal fragment without choice → no Choice key.
        const normalFrag: DialogueFragment = {
            lines: [{speaker: 'NPC', text: 'hello'}],
            mode: 'normal',
        };
        const normalWire = toWireFragment(normalFrag) as Record<string, unknown>;
        expect('Choice' in normalWire).toBe(false);
        expect('Lines' in normalWire).toBe(true);
        expect('Mode' in normalWire).toBe(true);
    });
});