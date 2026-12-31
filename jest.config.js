/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    rootDir: 'Scripts',
    roots: ['<rootDir>/VibeCore'],
    testMatch: ['<rootDir>/VibeCore/**/*.test.ts'],
    transform: {
        '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.jest.json' }],
    },
    moduleNameMapper: {
        '^@earendil-works/pi-agent-core$': '<rootDir>/../packages/agent/src/index.ts',
        '^@earendil-works/pi-agent-core/(.*)$': [
            '<rootDir>/../packages/agent/src/$1.ts',
            '<rootDir>/../packages/agent/src/$1/index.ts',
        ],
        '^@earendil-works/pi-ai$': '<rootDir>/../packages/ai/src/index.ts',
        '^@earendil-works/pi-ai/api/(.*)$': '<rootDir>/../packages/ai/src/api/$1.ts',
        '^@earendil-works/pi-ai/(.*)$': [
            '<rootDir>/../packages/ai/src/$1.ts',
            '<rootDir>/../packages/ai/src/$1/index.ts',
        ],
        '^@earendil-works/pi-schema$': '<rootDir>/../packages/schema/src/index.ts',
        '^@earendil-works/pi-schema/(.*)$': [
            '<rootDir>/../packages/schema/src/$1.ts',
            '<rootDir>/../packages/schema/src/$1/index.ts',
        ],
        '^@earendil-works/pi-telemetry$': '<rootDir>/../packages/telemetry/src/index.ts',
        '^@earendil-works/pi-telemetry/(.*)$': [
            '<rootDir>/../packages/telemetry/src/$1.ts',
            '<rootDir>/../packages/telemetry/src/$1/index.ts',
        ],
    },
};
