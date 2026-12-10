import type { Principal } from '../common/auth/principal';

declare global {
  namespace Express {
    interface Request {
      principal?: Principal;
    }
  }
}

export {};
