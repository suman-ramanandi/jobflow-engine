import { Injectable, NotFoundException, type PipeTransform } from '@nestjs/common';

/** Tokens are 43 base64url characters; anything else can't match, so don't query for it. */
@Injectable()
export class InvitationTokenPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) {
      throw new NotFoundException('This invitation is invalid or has expired');
    }
    return value;
  }
}
