import { PermanentJobError, type JobHandler } from '@jobflow/worker';
import nodemailer, { type Transporter } from 'nodemailer';

export interface WelcomeEmailPayload {
  email: string;
  name?: string;
}

let transport: Transporter | undefined;

function mailer(): Transporter {
  const url = process.env.SMTP_URL;
  if (!url) throw new PermanentJobError('SMTP_URL is not configured on this worker');
  transport ??= nodemailer.createTransport(url);
  return transport;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Sends a welcome email. Uses the job id as the Message-ID so a retry after a
 * timeout doesn't produce a second, different message in most mail clients.
 */
export const sendWelcomeEmail: JobHandler<WelcomeEmailPayload> = async ({ id, payload, log }) => {
  if (!payload.email || !EMAIL_PATTERN.test(payload.email)) {
    throw new PermanentJobError(`Invalid email address: ${JSON.stringify(payload.email)}`);
  }

  const info = await mailer().sendMail({
    from: process.env.SMTP_FROM ?? 'JobFlow <no-reply@jobflow.local>',
    to: payload.email,
    subject: 'Welcome aboard',
    text: `Hi ${payload.name ?? 'there'},\n\nThanks for signing up.\n`,
    messageId: `<${id}@jobflow.local>`,
  });
  log.info({ messageId: info.messageId }, 'Welcome email sent');
  return { messageId: info.messageId, accepted: info.accepted };
};
