import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { createHash } from 'node:crypto';
import type { Request } from 'express';

/** Rate limit per credential when one is presented, otherwise per client IP. */
@Injectable()
export class CredentialThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Request): Promise<string> {
    const auth = req.headers.authorization;
    if (auth) return `cred:${createHash('sha256').update(auth).digest('hex').slice(0, 32)}`;
    return `ip:${req.ip ?? 'unknown'}`;
  }
}
