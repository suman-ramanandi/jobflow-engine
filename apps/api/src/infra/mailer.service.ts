import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { ENV, type Env } from '../config/env';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly transport?: Transporter;

  constructor(@Inject(ENV) private readonly env: Env) {
    if (env.SMTP_URL) this.transport = createTransport(env.SMTP_URL);
  }

  get enabled(): boolean {
    return this.transport !== undefined;
  }

  /** Returns false instead of throwing: a mail outage shouldn't fail the request that caused it. */
  async send(mail: Mail): Promise<boolean> {
    if (!this.transport) return false;
    try {
      await this.transport.sendMail({ from: this.env.MAIL_FROM, ...mail });
      return true;
    } catch (err) {
      this.logger.warn(`Could not send "${mail.subject}": ${(err as Error).message}`);
      return false;
    }
  }
}
