import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StoryConfig } from './types';
import { validateStoryConfig } from './validation';

function loadExampleConfig(): StoryConfig {
    const path = resolve(__dirname, '..', '..', '..', 'Examples', 'Stories', 'rainy-post-station.json');
    return JSON.parse(readFileSync(path, 'utf8')) as StoryConfig;
}

describe('example story config', () => {
    it('loads, passes validation and contains neither secrets nor prewritten turn answers', () => {
        const config = loadExampleConfig();
        expect(() => validateStoryConfig(config)).not.toThrow();
        const raw = JSON.stringify(config);
        expect(raw).not.toMatch(/api[_-]?key|sk-[A-Za-z0-9]/i);
        expect(raw).not.toMatch(/"turns?"\s*:/);
        expect(raw).not.toMatch(/sentences/i);
    });
});



