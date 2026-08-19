import { BaseGenerator, GeneratorContext, ModelCallParams } from '../Core';

export interface WorldGeneratorInput {
    /** 世界主题，例如 "high fantasy"、"post-apocalyptic" */
    theme: string;
    /** 世界规模，默认 medium */
    size?: 'small' | 'medium' | 'large';
    /** 可选的额外约束 */
    constraints?: string;
}

export interface WorldRegion {
    name: string;
    description: string;
    climate?: string;
    dangerLevel?: 'low' | 'medium' | 'high';
}

export interface WorldGeneratorOutput {
    worldName: string;
    description: string;
    regions: WorldRegion[];
    /** 原始 LLM 输出，用于调试或后处理 */
    rawText: string;
}

export class WorldGenerator extends BaseGenerator<WorldGeneratorInput, WorldGeneratorOutput> {
    readonly name = 'WorldGenerator';

    protected readonly promptKey = 'world';
    protected readonly defaultParams: ModelCallParams = { temperature: 0.8, maxTokens: 2048 };

    async generate(input: WorldGeneratorInput, context: GeneratorContext): Promise<WorldGeneratorOutput> {
        const size = input.size || 'medium';
        const userPrompt = [
            `Generate a ${size} fantasy game world with theme "${input.theme}".`,
            input.constraints ? `Constraints: ${input.constraints}` : '',
            'Return JSON with fields: worldName (string), description (string), regions (array of {name, description, climate, dangerLevel}).',
            'Output only the JSON object, no markdown.',
        ]
            .filter(Boolean)
            .join('\n');

        this.log(context, `Generating world: theme=${input.theme}, size=${size}`);

        const text = await this.chat(
            { systemPrompt: this.loadPrompt(), userPrompt },
            context,
        );

        return this.parseWorld(input.theme, text);
    }

    private parseWorld(theme: string, text: string): WorldGeneratorOutput {
        let worldName = `${theme.charAt(0).toUpperCase() + theme.slice(1)} World`;
        let description = text;
        let regions: WorldRegion[] = [];

        try {
            const json = JSON.parse(text);
            if (json.worldName) worldName = String(json.worldName);
            if (json.description) description = String(json.description);
            if (Array.isArray(json.regions)) {
                regions = json.regions.map((r: Record<string, unknown>) => ({
                    name: String(r.name || 'Unnamed Region'),
                    description: String(r.description || ''),
                    climate: r.climate ? String(r.climate) : undefined,
                    dangerLevel: r.dangerLevel ? String(r.dangerLevel) : undefined,
                }));
            }
        } catch (e) {
            // Fallback to raw text if JSON parsing fails
            regions = [];
        }

        return { worldName, description, regions, rawText: text };
    }
}
