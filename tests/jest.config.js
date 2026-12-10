module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/system'],
  testMatch: ['**/*.int-spec.ts'],
  globalSetup: '<rootDir>/../apps/api/test/global-setup.ts',
  setupFiles: ['<rootDir>/../apps/api/test/env.ts'],
  testTimeout: 60_000,
};
