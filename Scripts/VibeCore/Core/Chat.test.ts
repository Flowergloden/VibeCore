import { toWireMessage, toWireMessages } from './Chat';

describe('toWireMessage', () => {
    it('serializes assistant toolCalls into OpenAI tool_calls wire shape', () => {
        const wire = toWireMessage({
            role: 'assistant',
            content: '我掷一下',
            toolCalls: [{ id: 'call_1', name: 'roll_dice', arguments: '{"faces":6}' }],
        });

        expect(wire).toEqual({
            role: 'assistant',
            content: '我掷一下',
            tool_calls: [
                {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'roll_dice', arguments: '{"faces":6}' },
                },
            ],
        });
    });

    it('serializes tool result message with tool_call_id and content', () => {
        const wire = toWireMessage({
            role: 'tool',
            toolCallId: 'call_1',
            name: 'roll_dice',
            content: '4',
        });

        expect(wire).toEqual({
            role: 'tool',
            content: '4',
            name: 'roll_dice',
            tool_call_id: 'call_1',
        });
    });

    it('keeps plain text messages byte-identical to the pre-extension shape', () => {
        expect(toWireMessage({ role: 'user', content: 'hello' })).toEqual({
            role: 'user',
            content: 'hello',
        });
        expect(toWireMessage({ role: 'system', content: 'sys', name: 'n' })).toEqual({
            role: 'system',
            content: 'sys',
            name: 'n',
        });
    });

    it('omits tool_calls for an empty toolCalls array', () => {
        const wire = toWireMessage({ role: 'assistant', content: '', toolCalls: [] });
        expect(wire).toEqual({ role: 'assistant', content: '' });
    });

    it('batch-converts mixed message lists', () => {
        const wires = toWireMessages([
            { role: 'user', content: 'goal' },
            {
                role: 'assistant',
                content: '',
                toolCalls: [{ id: 'c1', name: 'a', arguments: '{}' }],
            },
            { role: 'tool', toolCallId: 'c1', content: 'ok' },
        ]);
        expect(wires[1]).toHaveProperty('tool_calls');
        expect(wires[2]).toHaveProperty('tool_call_id');
    });
});