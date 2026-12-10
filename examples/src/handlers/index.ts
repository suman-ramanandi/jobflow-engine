import type { HandlerMap } from '@jobflow/worker';
import { sendWelcomeEmail } from './email';
import { generateThumbnails } from './image';
import { dailyReport } from './report';

export const handlers: HandlerMap = {
  'send-welcome-email': sendWelcomeEmail,
  'generate-thumbnails': generateThumbnails,
  'daily-report': dailyReport,
};
