import "./index";
import { DialogueGenerator, MockLLMClient } from './';

declare const argv: {
    getByName(name: string): unknown;
};

interface VRDialogue {
    OnDialogueResult: {
        Add(callback: (broadcastJson: string) => void | Promise<void>): void;
    };
    ProvideResult(handleId: number, fragmentJson: string): void;
}

const generator = new DialogueGenerator();

function main(): void {
    const VRDialogue = argv.getByName('VRDialogue') as VRDialogue | undefined;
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
        const { HandleId: handleId, History: history, LastChoiceId: lastChoiceId } = JSON.parse(broadcastJson);
        const fragment = await generator.generate(
            { history, lastChoiceId },
            ctx
        );
        VRDialogue.ProvideResult(handleId, JSON.stringify(fragment));
    });

    console.log("VibeRPG Entry loaded");
}

main();
