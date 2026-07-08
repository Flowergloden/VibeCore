import { GeneratorContext } from './types';

export interface Generator<TInput, TOutput> {
    readonly name: string;
    generate(input: TInput, context: GeneratorContext): Promise<TOutput>;
}

export abstract class BaseGenerator<TInput, TOutput> implements Generator<TInput, TOutput> {
    abstract readonly name: string;

    abstract generate(input: TInput, context: GeneratorContext): Promise<TOutput>;

    protected log(context: GeneratorContext, message: string): void {
        context.logger?.log(`[${this.name}] ${message}`);
    }

    protected warn(context: GeneratorContext, message: string): void {
        context.logger?.warn(`[${this.name}] ${message}`);
    }

    protected error(context: GeneratorContext, message: string): void {
        context.logger?.error(`[${this.name}] ${message}`);
    }
}
