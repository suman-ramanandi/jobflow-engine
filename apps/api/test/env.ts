// Loaded by jest before each integration test file.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://postgres:postgres@localhost:5432/jobflow_test?schema=public';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-test-access-secret-0000';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-test-refresh-secret-000';
process.env.CORS_ORIGINS = 'http://localhost:4200';
process.env.LOG_LEVEL = 'error';
process.env.RATE_LIMIT_PER_MINUTE = '100000';
process.env.JOBFLOW_MAX_PAYLOAD_BYTES = '4096';
