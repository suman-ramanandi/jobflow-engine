#!/usr/bin/env node
import './tracing';
import { resolve } from 'node:path';
import { loadWorkerConfig } from './config';
import { runWorker } from './index';
import type { HandlerMap } from './types';

/** Loads handler modules listed in JOBFLOW_HANDLER_MODULES and runs them. */
async function main(): Promise<void> {
  const { JOBFLOW_HANDLER_MODULES: modules } = loadWorkerConfig();
  const handlers: HandlerMap = {};

  for (const spec of modules) {
    const path = spec.startsWith('.') || spec.startsWith('/') ? resolve(spec) : spec;
    const mod = (await import(path)) as {
      handlers?: HandlerMap;
      default?: HandlerMap | { handlers?: HandlerMap };
    };
    const exported =
      mod.handlers ??
      (mod.default as { handlers?: HandlerMap })?.handlers ??
      (mod.default as HandlerMap);
    if (!exported || typeof exported !== 'object') {
      throw new Error(`Handler module "${spec}" must export \`handlers\``);
    }
    Object.assign(handlers, exported);
  }

  if (Object.keys(handlers).length === 0) {
    console.warn(
      'No handlers loaded (JOBFLOW_HANDLER_MODULES is empty). Jobs will fail as unknown.',
    );
  }
  await runWorker(handlers);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
