import { BaseGenerator, GeneratorContext } from '../Core';

export interface DialogueLine {
    speaker: string;
    text: string;
}

export interface DialogueOption {
    id: string;
    label: string;
}

export interface DialogueChoice {
    options: DialogueOption[];
}

export interface DialogueFragment {
    lines: DialogueLine[];
    choice?: DialogueChoice;
    mode: 'normal' | 'choice' | 'end';
    bHasChoice?: boolean;
}

export interface DialogueInput {
    history: DialogueFragment[];
    lastChoiceId?: string;
}

export class DialogueGenerator extends BaseGenerator<DialogueInput, DialogueFragment> {
    readonly name = 'DialogueGenerator';

    async generate(input: DialogueInput, context: GeneratorContext): Promise<DialogueFragment> {
        const prompt = this.buildPrompt(input);
        this.log(context, `Generating dialogue: history=${input.history.length}, lastChoiceId=${input.lastChoiceId ?? 'none'}`);

        const response = await context.llmClient.complete(
            {
                prompt,
                systemPrompt: 'You are a branching dialogue writer',
                temperature: 0.8,
                maxTokens: 1024,
            },
            context.abortSignal
        );

        return this.parseFragment(response.text);
    }

    private buildPrompt(input: DialogueInput): string {
        const parts = [
            'Continue the following RPG dialogue based on the provided history.',
            `History: ${JSON.stringify(input.history)}`,
        ];
        if (input.lastChoiceId) {
            parts.push(`Last choice: ${input.lastChoiceId}`);
        }
        parts.push(
            'Return JSON with fields: lines (array of {speaker, text}), mode (one of "normal", "choice", "end"), choice (optional, when mode is "choice": {options: [{id, label}]}).',
            'Output only the JSON object, no markdown.'
        );
        return parts.join('\n');
    }

    private parseFragment(text: string): DialogueFragment {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            return {
                lines: [{ speaker: 'Narrator', text: text }],
                mode: 'normal',
            };
        }

        const mode = this.normalizeMode(parsed);
        const lines = this.normalizeLines(parsed);
        const choice = this.normalizeChoice(parsed);

        if (mode === 'choice' && choice.options.length === 0) {
            throw new Error('Choice mode requires non-empty options');
        }

        const fragment: DialogueFragment = { lines, mode, bHasChoice: mode === 'choice' && choice.options.length > 0 };
        if (choice.options.length > 0) {
            fragment.choice = choice;
        }
        return fragment;
    }

    private normalizeMode(value: unknown): DialogueFragment['mode'] {
        if (typeof value === 'object' && value !== null) {
            const mode = (value as Record<string, unknown>).mode;
            if (mode === 'normal' || mode === 'choice' || mode === 'end') {
                return mode;
            }
        }
        return 'normal';
    }

    private normalizeLines(value: unknown): DialogueLine[] {
        if (typeof value !== 'object' || value === null) {
            return [];
        }
        const lines = (value as Record<string, unknown>).lines;
        if (!Array.isArray(lines)) {
            return [];
        }
        return lines
            .filter((line: unknown) => typeof line === 'object' && line !== null)
            .map((line: unknown) => ({
                speaker: String((line as Record<string, unknown>).speaker || 'Narrator'),
                text: String((line as Record<string, unknown>).text || ''),
            }));
    }

    private normalizeChoice(value: unknown): DialogueChoice {
        if (typeof value !== 'object' || value === null) {
            return { options: [] };
        }
        const choice = (value as Record<string, unknown>).choice;
        if (typeof choice !== 'object' || choice === null) {
            return { options: [] };
        }
        const options = (choice as Record<string, unknown>).options;
        if (!Array.isArray(options)) {
            return { options: [] };
        }
        return {
            options: options
                .filter((option: unknown) => typeof option === 'object' && option !== null)
                .map((option: unknown) => ({
                    id: String((option as Record<string, unknown>).id || ''),
                    label: String((option as Record<string, unknown>).label || ''),
                })),
        };
    }
}
