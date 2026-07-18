import "./index";
import type {DialogueFragment} from './';
import {DialogueGenerator, MockLLMClient} from './';
import {argv} from 'puerts';

interface VRDialogue {
    OnDialogueResult: {
        Add(callback: (broadcastJson: string) => void | Promise<void>): void;
    };
    ProvideResult(handleId: number, fragmentJson: string): void;
}

const generator = new DialogueGenerator();

function main(): void {
    const VRDialogue = argv.getByName('VRDialogue') as unknown as VRDialogue | undefined;
    if (!VRDialogue) {
        console.warn("VRDialogue not found in argv");
        return;
    }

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
            const handleId = (parsed.HandleId ?? parsed.handleId ?? -1) as number;
            const history = (parsed.History ?? parsed.history ?? []) as DialogueFragment[];
            const lastChoiceId = (parsed.LastChoiceId ?? parsed.lastChoiceId ?? '') as string;
            const fragment = await generator.generate({history, lastChoiceId}, ctx);
            VRDialogue.ProvideResult(handleId, JSON.stringify(fragment));
        } catch (err) {
            console.error(`OnDialogueResult handler failed: ${String(err)}`);
        }
    });

    console.log("VibeRPG Entry loaded");
}

main();
