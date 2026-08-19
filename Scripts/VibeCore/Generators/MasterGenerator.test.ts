import { MasterGenerator } from './MasterGenerator';
import { Generator, GeneratorContext, GeneratorRegistry, MockLLMClient } from '../Core';

function stubGenerator(): Generator<unknown, unknown> {
    return {
        name: 'stub',
        async generate(input, _context) {
            return { received: input };
        },
    };
}

const context: GeneratorContext = { llmClient: new MockLLMClient(['']) };

describe('MasterGenerator', () => {
    it('delegates to a registered sub-generator and wraps output', async () => {
        const registry = new GeneratorRegistry();
        registry.register('stub', stubGenerator);
        const master = new MasterGenerator(registry);

        const result = await master.generate({ generator: 'stub', params: { x: 1 } }, context);

        expect(result.generator).toBe('stub');
        expect(result.output).toEqual({ received: { x: 1 } });
    });

    it('throws with the registered names list for an unknown generator', async () => {
        const registry = new GeneratorRegistry();
        registry.register('stub', stubGenerator);
        const master = new MasterGenerator(registry);

        await expect(master.generate({ generator: 'nope', params: {} }, context)).rejects.toThrow('stub');
    });
});
