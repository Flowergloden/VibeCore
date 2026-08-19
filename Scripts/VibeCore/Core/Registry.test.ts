import { GeneratorRegistry } from './Registry';
import { Generator } from './Generator';

function stubGenerator(name: string): Generator<unknown, unknown> {
    return {
        name,
        async generate(input, _context) {
            return { name, input };
        },
    };
}

describe('GeneratorRegistry', () => {
    it('registers, creates, and lists generators', () => {
        const registry = new GeneratorRegistry();
        registry.register('alpha', () => stubGenerator('alpha'));
        registry.register('beta', () => stubGenerator('beta'));

        const created = registry.create('alpha');

        expect(created.name).toBe('alpha');
        expect(registry.list()).toEqual(['alpha', 'beta']);
    });

    it('throws on duplicate registration with the name in the message', () => {
        const registry = new GeneratorRegistry();
        registry.register('dup', () => stubGenerator('dup'));

        expect(() => registry.register('dup', () => stubGenerator('dup'))).toThrow('dup');
    });

    it('throws on unknown create with the available list in the message', () => {
        const registry = new GeneratorRegistry();
        registry.register('alpha', () => stubGenerator('alpha'));

        expect(() => registry.create('nope')).toThrow('alpha');
    });
});
