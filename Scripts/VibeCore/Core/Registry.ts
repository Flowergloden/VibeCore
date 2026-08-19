import { Generator } from './Generator';

/**
 * 生成器注册表。
 *
 * 以名字注册生成器工厂，供 `MasterGenerator` 按名调度。
 * 注册名唯一；未注册名在 `create` 时抛错，错误信息含可用列表。
 */
export class GeneratorRegistry {
    private readonly factories = new Map<string, () => Generator<unknown, unknown>>();

    /**
     * 注册生成器工厂。
     * @param name 唯一注册名
     * @param factory 返回生成器实例的工厂函数
     * @throws 重名注册时抛错，错误信息含 name
     */
    register(name: string, factory: () => Generator<unknown, unknown>): void {
        if (this.factories.has(name)) {
            throw new Error(`GeneratorRegistry: generator "${name}" is already registered`);
        }
        this.factories.set(name, factory);
    }

    /**
     * 按名创建生成器实例。
     * @param name 已注册的生成器名
     * @returns 新创建的生成器实例
     * @throws 未注册名时抛错，错误信息含 name 与 `list()` 结果
     */
    create(name: string): Generator<unknown, unknown> {
        const factory = this.factories.get(name);
        if (factory === undefined) {
            throw new Error(
                `GeneratorRegistry: generator "${name}" is not registered. Available: ${this.list().join(', ')}`,
            );
        }
        return factory();
    }

    /**
     * 已注册生成器名数组，排序稳定。
     * @returns 注册名列表（按字典序排序）
     */
    list(): string[] {
        return [...this.factories.keys()].sort();
    }
}