import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { RelativeTimePipe } from '../../core/format';
import type { AuditEntry, Invitation, Member, Role } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { JsonBlock } from '../../shared/json-block';

type Tab = 'organization' | 'members' | 'audit' | 'api';

const ROLES: Role[] = ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'];

const PERMISSIONS: { action: string; minimum: Role }[] = [
  { action: 'View queues, jobs, workers and metrics', minimum: 'VIEWER' },
  { action: 'Submit, retry, cancel and replay jobs', minimum: 'DEVELOPER' },
  { action: 'Pause queues, manage schedules', minimum: 'DEVELOPER' },
  { action: 'Create applications, queues and API keys', minimum: 'ADMIN' },
  { action: 'Manage members, read the audit log', minimum: 'ADMIN' },
  { action: 'Grant or remove the owner role', minimum: 'OWNER' },
];

const RANK: Record<Role, number> = { VIEWER: 0, DEVELOPER: 1, ADMIN: 2, OWNER: 3 };

@Component({
  selector: 'app-settings',
  imports: [FormsModule, DatePipe, RelativeTimePipe, JsonBlock],
  template: `
    <h1 class="page-title mb-1">Settings</h1>
    <p class="muted mb-6 text-sm">
      Signed in as {{ auth.me()?.user?.name }} ({{ auth.me()?.user?.email }}),
      {{ auth.role()?.toLowerCase() }} of {{ auth.organization()?.name }}.
    </p>

    <div class="mb-4 flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
      @for (t of tabs; track t.id) {
        @if (!t.admin || auth.can('ADMIN')) {
          <button
            class="-mb-px border-b-2 px-3 py-2 text-sm font-medium"
            [class.border-indigo-500]="tab() === t.id"
            [class.border-transparent]="tab() !== t.id"
            [class.text-zinc-500]="tab() !== t.id"
            (click)="open(t.id)"
          >
            {{ t.label }}
          </button>
        }
      }
    </div>

    @switch (tab()) {
      @case ('organization') {
        <section class="card max-w-xl space-y-4 p-4">
          <div>
            <label class="label" for="org-name">Organization name</label>
            <div class="flex gap-2">
              <input
                id="org-name"
                class="input"
                [(ngModel)]="orgName"
                [disabled]="!auth.can('ADMIN')"
                maxlength="100"
              />
              @if (auth.can('ADMIN')) {
                <button class="btn-primary" (click)="renameOrg()" [disabled]="!orgName.trim()">
                  Save
                </button>
              }
            </div>
            <p class="muted mt-1 text-xs">
              Slug <code class="font-mono">{{ auth.organization()?.slug }}</code> · id
              <code class="font-mono">{{ auth.organization()?.id }}</code>
            </p>
          </div>
        </section>

        <section class="card mt-4 max-w-xl space-y-2 p-4">
          <h2 class="text-sm font-semibold">New organization</h2>
          <p class="muted text-sm">
            Organizations are fully separate tenants. You become the owner of the new one.
          </p>
          <div class="flex gap-2">
            <input
              class="input"
              [(ngModel)]="newOrgName"
              placeholder="Acme staging"
              maxlength="100"
            />
            <button
              class="btn-secondary whitespace-nowrap"
              (click)="createOrg()"
              [disabled]="!newOrgName.trim()"
            >
              Create and switch
            </button>
          </div>
        </section>

        <section class="card mt-4 overflow-hidden">
          <h2 class="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">
            Roles
          </h2>
          <table class="table">
            <thead>
              <tr>
                <th></th>
                @for (role of roles; track role) {
                  <th class="text-center">{{ role.toLowerCase() }}</th>
                }
              </tr>
            </thead>
            <tbody>
              @for (p of permissions; track p.action) {
                <tr>
                  <td>{{ p.action }}</td>
                  @for (role of roles; track role) {
                    <td class="text-center">{{ allows(role, p.minimum) ? '✓' : '' }}</td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </section>
      }

      @case ('members') {
        <section class="card mb-4 p-4">
          <h2 class="mb-2 text-sm font-semibold">Invite someone</h2>
          <div class="flex flex-wrap gap-2">
            <input
              class="input max-w-xs"
              type="email"
              [(ngModel)]="newEmail"
              placeholder="teammate@example.com"
              aria-label="Email to invite"
            />
            <select class="input max-w-40" [(ngModel)]="newRole" aria-label="Role">
              @for (role of grantable(); track role) {
                <option [value]="role">{{ role.toLowerCase() }}</option>
              }
            </select>
            <button class="btn-primary" (click)="invite()" [disabled]="!newEmail.trim()">
              Send invite
            </button>
          </div>
          <p class="muted mt-1 text-xs">
            The link works once. They sign in or create an account with that email to accept.
          </p>
          @if (lastLink(); as link) {
            <div class="mt-3 rounded-md bg-zinc-100 p-2 text-xs dark:bg-zinc-800">
              <p class="mb-1">
                {{
                  lastEmailSent()
                    ? 'Email sent. You can also share the link:'
                    : 'Email is not configured, so share this link yourself:'
                }}
              </p>
              <div class="flex items-center gap-2">
                <code class="truncate" data-testid="invite-link">{{ link }}</code>
                <button class="btn-ghost text-xs" (click)="copy(link)">Copy</button>
              </div>
            </div>
          }
        </section>

        @if (invitations().length) {
          <section class="card mb-4 overflow-hidden">
            <table class="table">
              <thead>
                <tr>
                  <th>Pending invitation</th>
                  <th>Role</th>
                  <th>Invited by</th>
                  <th>Expires</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                @for (inv of invitations(); track inv.id) {
                  <tr>
                    <td>{{ inv.email }}</td>
                    <td class="muted">{{ inv.role.toLowerCase() }}</td>
                    <td class="muted">{{ inv.invitedBy.name }}</td>
                    <td class="muted whitespace-nowrap">{{ inv.expiresAt | date: 'medium' }}</td>
                    <td class="text-right">
                      <button class="btn-ghost text-xs text-red-600" (click)="revoke(inv)">
                        Revoke
                      </button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }

        <section class="card overflow-hidden">
          <table class="table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Role</th>
                <th>Joined</th>
                <th>Last login</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              @for (m of members(); track m.id) {
                <tr>
                  <td>
                    <p class="font-medium">{{ m.user.name }}</p>
                    <p class="muted text-xs">{{ m.user.email }}</p>
                  </td>
                  <td>
                    <select
                      class="input w-36 py-1"
                      [attr.aria-label]="'Role for ' + m.user.email"
                      [ngModel]="m.role"
                      (ngModelChange)="changeRole(m, $event)"
                      [disabled]="!canManage(m)"
                    >
                      @for (role of roles; track role) {
                        <option [value]="role" [disabled]="!grantable().includes(role)">
                          {{ role.toLowerCase() }}
                        </option>
                      }
                    </select>
                  </td>
                  <td class="muted whitespace-nowrap">{{ m.createdAt | date: 'mediumDate' }}</td>
                  <td class="muted whitespace-nowrap">
                    {{ m.user.lastLoginAt ? (m.user.lastLoginAt | relative) : 'never' }}
                  </td>
                  <td class="text-right">
                    @if (canManage(m) || m.user.id === auth.me()?.user?.id) {
                      <button class="btn-ghost text-xs text-red-600" (click)="removeMember(m)">
                        {{ m.user.id === auth.me()?.user?.id ? 'Leave' : 'Remove' }}
                      </button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      }

      @case ('audit') {
        <section class="card overflow-hidden">
          <table class="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Action</th>
                <th>Actor</th>
                <th>Resource</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              @for (entry of audit(); track entry.id) {
                <tr
                  class="cursor-pointer"
                  (click)="expanded.set(expanded() === entry.id ? null : entry.id)"
                >
                  <td class="muted whitespace-nowrap">{{ entry.createdAt | date: 'medium' }}</td>
                  <td class="font-mono text-xs">{{ entry.action }}</td>
                  <td class="text-xs">
                    {{ entry.actorType.toLowerCase() }}
                    <span class="muted font-mono">{{ entry.actorId?.slice(0, 8) }}</span>
                  </td>
                  <td class="text-xs">
                    {{ entry.resourceType }}
                    <span class="muted font-mono">{{ entry.resourceId?.slice(0, 8) }}</span>
                  </td>
                  <td class="muted font-mono text-xs">{{ entry.ipAddress }}</td>
                </tr>
                @if (expanded() === entry.id) {
                  <tr>
                    <td colspan="5" class="bg-zinc-50 dark:bg-zinc-900/60">
                      <app-json
                        [value]="{ metadata: entry.metadata, requestId: entry.requestId }"
                      />
                    </td>
                  </tr>
                }
              } @empty {
                <tr>
                  <td colspan="5" class="muted py-8 text-center">No audit entries yet.</td>
                </tr>
              }
            </tbody>
          </table>
          @if (auditCursor()) {
            <div class="border-t border-zinc-200 p-3 text-center dark:border-zinc-800">
              <button class="btn-ghost text-sm" (click)="loadAudit(true)">Load more</button>
            </div>
          }
        </section>
      }

      @case ('api') {
        <section class="card max-w-2xl space-y-4 p-4 text-sm">
          <div>
            <h2 class="font-semibold">REST API</h2>
            <p class="muted">
              Base URL <code class="font-mono">{{ origin }}/api/v1</code>. Interactive reference at
              <a
                href="/api/docs"
                target="_blank"
                rel="noopener"
                class="text-indigo-600 hover:underline dark:text-indigo-400"
                >/api/docs</a
              >.
            </p>
          </div>
          <div>
            <h2 class="font-semibold">Authentication</h2>
            <p class="muted">
              Services authenticate with an application API key, created on an application's page.
              Send it as <code class="font-mono">Authorization: Bearer jf_…</code>. A key can only
              reach its own application's queues, jobs and schedules.
            </p>
          </div>
          <div>
            <h2 class="font-semibold">SDK</h2>
            <pre
              class="overflow-x-auto rounded-lg bg-zinc-950 p-3 font-mono text-xs text-zinc-100"
              >{{ sdkSnippet }}</pre>
          </div>
          <div>
            <h2 class="font-semibold">Idempotency</h2>
            <p class="muted">
              Send an <code class="font-mono">Idempotency-Key</code> header when creating jobs.
              Repeats within 24 hours return the original job.
            </p>
          </div>
        </section>
      }
    }
  `,
})
export class Settings {
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  protected readonly auth = inject(AuthService);

  protected readonly tabs: { id: Tab; label: string; admin: boolean }[] = [
    { id: 'organization', label: 'Organization', admin: false },
    { id: 'members', label: 'Members', admin: true },
    { id: 'audit', label: 'Audit log', admin: true },
    { id: 'api', label: 'API', admin: false },
  ];
  protected readonly roles = ROLES;
  protected readonly permissions = PERMISSIONS;
  protected readonly origin = location.origin;
  protected readonly sdkSnippet = `import { JobFlowClient } from '@jobflow/sdk';

const jobflow = new JobFlowClient({ baseUrl: '${location.origin}', apiKey: process.env.JOBFLOW_API_KEY });
await jobflow.jobs.create({ queue: 'email', name: 'welcome-email', payload: { to: 'ada@example.com' } });`;

  protected readonly tab = signal<Tab>('organization');
  protected readonly members = signal<Member[]>([]);
  protected readonly invitations = signal<Invitation[]>([]);
  protected readonly lastLink = signal<string | null>(null);
  protected readonly lastEmailSent = signal(false);
  protected readonly audit = signal<AuditEntry[]>([]);
  protected readonly auditCursor = signal<string | null>(null);
  protected readonly expanded = signal<string | null>(null);

  protected orgName = this.auth.organization()?.name ?? '';
  protected newOrgName = '';
  protected newEmail = '';
  protected newRole: Role = 'DEVELOPER';

  protected open(tab: Tab): void {
    this.tab.set(tab);
    if (tab === 'members') void this.loadMembers();
    if (tab === 'audit') void this.loadAudit();
  }

  protected allows(role: Role, minimum: Role): boolean {
    return RANK[role] >= RANK[minimum];
  }

  /** Mirrors the API: only owners can hand out or take away the owner role. */
  protected grantable(): Role[] {
    return this.auth.can('OWNER') ? ROLES : ROLES.filter((r) => r !== 'OWNER');
  }

  protected canManage(member: Member): boolean {
    if (!this.auth.can('ADMIN')) return false;
    return member.role !== 'OWNER' || this.auth.can('OWNER');
  }

  protected async renameOrg(): Promise<void> {
    try {
      await this.api.patch('/organizations/current', { name: this.orgName.trim() });
      await this.auth.loadMe();
      this.ui.toast('Organization renamed');
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async createOrg(): Promise<void> {
    try {
      const org = await this.api.post<{ id: string }>('/organizations', {
        name: this.newOrgName.trim(),
      });
      this.newOrgName = '';
      await this.auth.switchOrganization(org.id);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  private async loadMembers(): Promise<void> {
    try {
      const [members, invitations] = await Promise.all([
        this.api.get<Member[]>('/organizations/current/members'),
        this.api.get<Invitation[]>('/organizations/current/invitations'),
      ]);
      this.members.set(members);
      this.invitations.set(invitations);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async invite(): Promise<void> {
    try {
      const email = this.newEmail.trim();
      const created = await this.api.post<Invitation>('/organizations/current/invitations', {
        email,
        role: this.newRole,
      });
      this.lastLink.set(created.link ?? null);
      this.lastEmailSent.set(created.emailSent ?? false);
      this.ui.toast(created.emailSent ? `Invitation sent to ${email}` : 'Invitation created');
      this.newEmail = '';
      await this.loadMembers();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async revoke(invitation: Invitation): Promise<void> {
    try {
      await this.api.delete(`/organizations/current/invitations/${invitation.id}`);
      this.ui.toast(`Invitation for ${invitation.email} revoked`);
      await this.loadMembers();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    this.ui.toast('Link copied');
  }

  protected async changeRole(member: Member, role: Role): Promise<void> {
    try {
      await this.api.patch(`/organizations/current/members/${member.id}`, { role });
      this.ui.toast(`${member.user.name} is now ${role.toLowerCase()}`);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
    await this.loadMembers();
  }

  protected async removeMember(member: Member): Promise<void> {
    const self = member.user.id === this.auth.me()?.user.id;
    const ok = await this.ui.confirm({
      title: self ? 'Leave this organization?' : `Remove ${member.user.name}?`,
      message: self
        ? 'You lose access immediately and will be signed out of it.'
        : 'They lose access immediately and their sessions for this organization are revoked.',
      confirmLabel: self ? 'Leave' : 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.delete(`/organizations/current/members/${member.id}`);
      if (self) {
        await this.auth.logout();
        return;
      }
      await this.loadMembers();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async loadAudit(more = false): Promise<void> {
    try {
      const page = await this.api.page<AuditEntry>('/organizations/current/audit-logs', {
        limit: 50,
        cursor: more ? this.auditCursor() : null,
      });
      this.audit.update((rows) => (more ? [...rows, ...page.data] : page.data));
      this.auditCursor.set(page.meta.nextCursor);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }
}
