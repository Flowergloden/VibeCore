import "./index";
import type {DialogueRequestContext} from './';
import {DialogueGenerator, DialogueManager, MockLLMClient, toWireFragment} from './';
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

function main(): void {
    const VRDialogue = argv.getByName('VRDialogue') as unknown as VRDialogue | undefined;
    if (!VRDialogue) {
        console.warn("VRDialogue not found in argv");
        return;
    }

    const manager = new DialogueManager(new DialogueGenerator());

    const ctx = {
        llmClient: new MockLLMClient([
            '{"lines":[{"speaker":"NPC","text":"Hello"}],"mode":"normal"}',
            '{"lines":[{"speaker":"NPC","text":"What now?"}],"mode":"choice","choice":{"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}}',
            '{"lines":[{"speaker":"NPC","text":"Goodbye"}],"mode":"end"}',
        ]),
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
