import { LLMClient, LLMRequest, LLMResponse } from './types';

export class MockLLMClient implements LLMClient {
    private index = 0;

    constructor(private readonly fixtures: string[]) {}

    async complete(_request: LLMRequest, _signal?: AbortSignal): Promise<LLMResponse> {
        const text = this.fixtures[this.index % this.fixtures.length];
        this.index++;
        return { text };
    }
}
