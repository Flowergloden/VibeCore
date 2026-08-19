import {
    BaseGenerator,
    CompressionStrategy,
    ContextBudget,
    GeneratorContext,
    ModelCallParams,
    SummarizeCompression,
} from '../Core';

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

    protected readonly promptKey = 'dialogue-system';

    protected readonly defaultParams: ModelCallParams = {
        temperature: 0.8,
        maxTokens: 1024,
        responseFormat: 'json_object',
    };

    protected readonly budget: ContextBudget = {
        maxPromptTokens: 4000,
        reserveForResponse: 1024,
    };

    protected readonly compression: CompressionStrategy = new SummarizeCompression();

    async generate(input: DialogueInput, context: GeneratorContext): Promise<DialogueFragment> {
        this.log(context, `Generating dialogue: history=${input.history.length}, lastChoiceId=${input.lastChoiceId ?? 'none'}`);

        const instruction = [
            'Continue the following RPG dialogue based on the provided history.',
            input.lastChoiceId ? `Last choice: ${input.lastChoiceId}` : '',
        ].filter(Boolean).join('\n');

        const text = await this.chat(
            {
                systemPrompt: this.loadPrompt(),
                history: [{ role: 'user', content: JSON.stringify(input.history) }],
                userPrompt: instruction,
            },
            context,
        );

        return this.parseFragment(text);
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
