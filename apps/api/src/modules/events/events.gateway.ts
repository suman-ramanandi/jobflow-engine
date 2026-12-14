import { Inject, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import {
  ACCESS_REVOKED_CHANNEL,
  createRedis,
  EVENTS_CHANNEL,
  isEventType,
  type PublishedEvent,
  type Redis,
} from '@jobflow/shared';
import type { Server, Socket } from 'socket.io';
import { currentMembership } from '../../common/auth/auth.guard';
import { TokenService } from '../../common/auth/token.service';
import type { UserPrincipal } from '../../common/auth/principal';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';

interface EventFilter {
  types?: string[];
  queueIds?: string[];
  jobId?: string;
}

interface SocketState {
  principal: UserPrincipal;
  filter: EventFilter;
}

/**
 * Pushes outbox events to dashboards. Each API instance subscribes to the Redis
 * channel itself and only delivers to its own sockets, so there's no need for the
 * Socket.IO Redis adapter.
 */
// CORS for the socket server is configured on the adapter in main.ts.
@WebSocketGateway()
export class EventsGateway implements OnGatewayConnection, OnModuleInit, OnApplicationShutdown {
  @WebSocketServer() private server!: Server;
  private readonly logger = new Logger(EventsGateway.name);
  private subscriber?: Redis;

  constructor(
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async onModuleInit(): Promise<void> {
    this.subscriber = createRedis(this.env.REDIS_URL, { name: 'jobflow-api-events' });
    this.subscriber.on('message', (channel, message) =>
      channel === ACCESS_REVOKED_CHANNEL ? this.revoke(message) : this.dispatch(message),
    );
    await this.subscriber.subscribe(EVENTS_CHANNEL, ACCESS_REVOKED_CHANNEL);
  }

  onApplicationShutdown(): void {
    this.subscriber?.disconnect();
  }

  async handleConnection(socket: Socket): Promise<void> {
    const token = (socket.handshake.auth as { token?: unknown })?.token;
    let principal: UserPrincipal;
    try {
      if (typeof token !== 'string') throw new Error('missing token');
      const member = await currentMembership(this.prisma, this.tokens.verifyAccessToken(token));
      if (!member) throw new Error('not a member');
      principal = member;
    } catch {
      socket.emit('error', { code: 'unauthorized', message: 'Invalid or missing access token' });
      socket.disconnect(true);
      return;
    }

    socket.data = { principal, filter: {} } satisfies SocketState;
    void socket.join(`org:${principal.organizationId}`);

    // Don't let a socket outlive the token it authenticated with.
    const exp = decodeExp(token as string);
    if (exp) {
      const timer = setTimeout(
        () => {
          socket.emit('auth_expired');
          socket.disconnect(true);
        },
        Math.max(0, exp * 1000 - Date.now()),
      );
      socket.once('disconnect', () => clearTimeout(timer));
    }
  }

  @SubscribeMessage('subscribe')
  subscribe(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const filter = parseFilter(body);
    (socket.data as SocketState).filter = filter;
    return { ok: true, filter };
  }

  /** A removed member's open sockets would otherwise keep streaming until their token expires. */
  private revoke(message: string): void {
    let target: { userId?: string; organizationId?: string };
    try {
      target = JSON.parse(message) as typeof target;
    } catch {
      return;
    }
    const room = this.server.sockets.adapter.rooms.get(`org:${target.organizationId}`);
    for (const id of room ?? []) {
      const socket = this.server.sockets.sockets.get(id);
      const state = socket?.data as SocketState | undefined;
      if (socket && state?.principal?.userId === target.userId) {
        socket.emit('access_revoked');
        socket.disconnect(true);
      }
    }
  }

  private dispatch(message: string): void {
    let event: PublishedEvent;
    try {
      event = JSON.parse(message) as PublishedEvent;
    } catch {
      this.logger.warn('Dropping malformed event from Redis');
      return;
    }

    // Events without an organization (shared worker status) go to everyone, without
    // saying which host they came from.
    const targets = event.organizationId
      ? this.server.sockets.adapter.rooms.get(`org:${event.organizationId}`)
      : new Set(this.server.sockets.sockets.keys());
    if (!targets) return;
    if (!event.organizationId) event = anonymize(event);

    for (const id of targets) {
      const socket = this.server.sockets.sockets.get(id);
      const state = socket?.data as SocketState | undefined;
      if (socket && state && matches(state.filter, event)) socket.emit('event', event);
    }
  }
}

export function anonymize(event: PublishedEvent): PublishedEvent {
  const { workerId, reason } = event.data as { workerId?: string; reason?: string };
  return {
    ...event,
    data: { workerId, name: 'Shared worker', hostname: '', reason },
  } as PublishedEvent;
}

function matches(filter: EventFilter, event: PublishedEvent): boolean {
  if (
    filter.types?.length &&
    !filter.types.some(
      (t) => t === event.type || (t.endsWith('.*') && event.type.startsWith(t.slice(0, -1))),
    )
  ) {
    return false;
  }
  const data = event.data as { queueId?: string; jobId?: string };
  if (filter.queueIds?.length && (!data.queueId || !filter.queueIds.includes(data.queueId)))
    return false;
  if (filter.jobId && data.jobId !== filter.jobId) return false;
  return true;
}

function parseFilter(body: unknown): EventFilter {
  if (!body || typeof body !== 'object') return {};
  const raw = body as Record<string, unknown>;
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : undefined;
  return {
    types: strings(raw.types)?.filter((t) => isEventType(t) || /^[a-z]+\.\*$/.test(t)),
    queueIds: strings(raw.queueIds),
    jobId: typeof raw.jobId === 'string' ? raw.jobId : undefined,
  };
}

function decodeExp(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
      exp?: number;
    };
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}
