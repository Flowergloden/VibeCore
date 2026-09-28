import { groupToolChains } from './ToolChain';
import { ChatMessage } from './Chat';

function assistantWithToolCalls(id: string): ChatMessage {
    return {
        role: 'assistant',
        content: '',
        toolCalls: [{ id, name: 'roll_dice', arguments: '{}' }],
    };
}

function toolMessage(id: string): ChatMessage {
    return { role: 'tool', content: `result of ${id}`, toolCallId: id };
}

describe('groupToolChains', () => {
    it('keeps a message without toolCalls as a single-message unit', () => {
        const messages: ChatMessage[] = [
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'hello' },
        ];
        expect(groupToolChains(messages)).toEqual([[messages[0]], [messages[1]]]);
    });

    it('merges an assistant tool-call message with its following tool replies into one unit', () => {
        const chain = [assistantWithToolCalls('c1'), toolMessage('c1')];
        const tail: ChatMessage = { role: 'user', content: 'again' };
        expect(groupToolChains([...chain, tail])).toEqual([chain, [tail]]);
    });

    it('handles consecutive chain groups without merging them', () => {
        const chainA = [assistantWithToolCalls('c1'), toolMessage('c1')];
        const chainB = [assistantWithToolCalls('c2'), toolMessage('c2'), toolMessage('c2b')];
        expect(groupToolChains([...chainA, ...chainB])).toEqual([chainA, chainB]);
    });

    it('handles a chain group at both the head and the tail of the list', () => {
        const head = [assistantWithToolCalls('c1'), toolMessage('c1')];
        const middle: ChatMessage = { role: 'user', content: 'mid' };
        const tail = [assistantWithToolCalls('c2'), toolMessage('c2')];
        expect(groupToolChains([...head, middle, ...tail])).toEqual([head, [middle], tail]);
    });
});
