import { DestroyRef, Injectable, effect, inject, signal } from '@angular/core';
import { Subject, filter } from 'rxjs';
import { io, type Socket } from 'socket.io-client';
import { AuthService } from './auth.service';
import type { LiveEvent } from './models';

/** Live lifecycle events from the API's Socket.IO gateway. */
@Injectable({ providedIn: 'root' })
export class EventsService {
  private readonly auth = inject(AuthService);
  private socket?: Socket;
  private readonly stream = new Subject<LiveEvent>();
  private readonly seen = new Set<string>();

  readonly connected = signal(false);

  constructor() {
    effect(() => {
      const token = this.auth.token();
      if (token && !this.socket) this.connect();
      if (!token && this.socket) this.disconnect();
    });
  }

  /** Subscribe to events whose type matches one of the prefixes; unsubscribes with the caller. */
  on(
    prefixes: string[],
    handler: (event: LiveEvent) => void,
    destroyRef = inject(DestroyRef),
  ): void {
    const sub = this.stream
      .pipe(filter((e) => prefixes.some((p) => e.type === p || e.type.startsWith(p))))
      .subscribe(handler);
    destroyRef.onDestroy(() => sub.unsubscribe());
  }

  private connect(): void {
    this.socket = io({
      path: '/socket.io',
      transports: ['websocket'],
      // Read on every (re)connect, so a refreshed token is picked up.
      auth: (cb) => cb({ token: this.auth.token() }),
    });
    this.socket.on('connect', () => this.connected.set(true));
    this.socket.on('disconnect', () => this.connected.set(false));
    this.socket.on('auth_expired', async () => {
      if (await this.auth.refresh()) this.socket?.connect();
    });
    this.socket.on('event', (event: LiveEvent) => {
      // Delivery is at-least-once; drop repeats.
      if (this.seen.has(event.id)) return;
      this.seen.add(event.id);
      if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value as string);
      this.stream.next(event);
    });
  }

  private disconnect(): void {
    this.socket?.disconnect();
    this.socket = undefined;
    this.connected.set(false);
  }
}
