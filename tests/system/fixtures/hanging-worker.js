// Started as a child process by the crash test, then killed with SIGKILL mid-job.
const { JobFlowWorker, loadWorkerConfig } = require('@jobflow/worker');
const pino = require('pino');

const worker = new JobFlowWorker({
  config: loadWorkerConfig({ ...process.env, WORKER_HTTP_PORT: '0' }),
  handlers: { hang: () => new Promise(() => {}) },
  logger: pino({ level: 'silent' }),
});

worker.start().then(() => process.send?.({ workerId: worker.id }));
