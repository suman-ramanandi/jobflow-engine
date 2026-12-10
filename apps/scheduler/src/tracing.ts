// Loaded first by main.ts so the instrumentations can patch modules before they are used.
import { startTelemetry } from '@jobflow/shared/dist/telemetry';

startTelemetry({ service: 'jobflow-scheduler', version: process.env.JOBFLOW_VERSION });
