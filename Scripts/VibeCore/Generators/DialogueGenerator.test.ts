import { DialogueGenerator, DialogueInput } from './DialogueGenerator';
import { MockLLMClient } from '../Core';

function createContext(text: string) {
    return {
        llmClient: new MockLLMClient([text]),
    };
}

describe('DialogueGenerator', () => {
    const generator = new DialogueGenerator();

    it('parses a valid normal fragment', async () => {
        const input: DialogueInput = { history: [] };
        const text = JSON.stringify({
            mode: 'normal',
            lines: [{ speaker: 'NPC', text: 'Hello, traveler.' }],
        });

        const fragment = await generator.generate(input, createContext(text));

        expect(fragment.mode).toBe('normal');
        expect(fragment.lines).toHaveLength(1);
        expect(fragment.lines[0]).toEqual({ speaker: 'NPC', text: 'Hello, traveler.' });
        expect(fragment.choice).toBeUndefined();
    });

    it('parses a valid choice fragment with bHasChoice', async () => {
        const input: DialogueInput = { history: [] };
        const text = JSON.stringify({
            mode: 'choice',
            lines: [{ speaker: 'NPC', text: 'Choose wisely.' }],
            choice: { options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
            bHasChoice: true,
        });

        const fragment = await generator.generate(input, createContext(text));

        expect(fragment.mode).toBe('choice');
        expect(fragment.bHasChoice).toBe(true);
        expect(fragment.choice?.options).toHaveLength(2);
    });

    it('falls back to a single-line normal fragment on malformed JSON', async () => {
        const input: DialogueInput = { history: [] };
        const rawText = 'not valid json';

        const fragment = await generator.generate(input, createContext(rawText));

        expect(fragment.mode).toBe('normal');
        expect(fragment.lines).toHaveLength(1);
        expect(fragment.lines[0]).toEqual({ speaker: 'Narrator', text: rawText });
    });
});
