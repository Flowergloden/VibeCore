import { DefaultContextAssembler } from './ContextAssembler';
import { ChatMessage } from './Chat';

const assembler = new DefaultContextAssembler();

describe('DefaultContextAssembler', () => {
    it('assembles system, tools, history, user in strict order with correct roles', () => {
        const history: ChatMessage[] = [
            { role: 'user', content: 'old user' },
            { role: 'assistant', content: 'old assistant' },
        ];

        const messages = assembler.assemble({
            systemPrompt: 'sys',
            toolsPrompt: 'tools',
            history,
            userPrompt: 'current user',
        });

        expect(messages).toHaveLength(5);
        expect(messages[0]).toEqual({ role: 'system', content: 'sys' });
        expect(messages[1]).toEqual({ role: 'system', content: 'tools' });
        expect(messages[2]).toEqual(history[0]);
        expect(messages[3]).toEqual(history[1]);
        expect(messages[4]).toEqual({ role: 'user', content: 'current user' });
    });

    it('produces exactly one user message when only userPrompt is given', () => {
        const messages = assembler.assemble({ userPrompt: 'only' });

        expect(messages).toHaveLength(1);
        expect(messages[0]).toEqual({ role: 'user', content: 'only' });
    });

    it('skips empty segments', () => {
        const messages = assembler.assemble({
            systemPrompt: '',
            toolsPrompt: '',
            history: [],
            userPrompt: 'x',
        });

        expect(messages).toHaveLength(1);
        expect(messages[0]).toEqual({ role: 'user', content: 'x' });
    });
});
