import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { AuthLayout } from './auth-layout';

@Component({
  selector: 'app-login',
  imports: [FormsModule, RouterLink, AuthLayout],
  template: `
    <app-auth-layout title="Sign in to JobFlow">
      <form class="space-y-4" (ngSubmit)="submit()" #form="ngForm">
        <div>
          <label class="label" for="email">Email</label>
          <input
            id="email"
            class="input"
            type="email"
            name="email"
            [(ngModel)]="email"
            required
            autocomplete="email"
          />
        </div>
        <div>
          <label class="label" for="password">Password</label>
          <input
            id="password"
            class="input"
            type="password"
            name="password"
            [(ngModel)]="password"
            required
            autocomplete="current-password"
          />
        </div>
        @if (error()) {
          <p class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error() }}</p>
        }
        <button class="btn-primary w-full" type="submit" [disabled]="busy() || form.invalid">
          {{ busy() ? 'Signing in…' : 'Sign in' }}
        </button>
      </form>
      <p class="muted mt-6 text-center text-sm">
        New here?
        <a
          routerLink="/register"
          queryParamsHandling="preserve"
          class="font-medium text-indigo-600 dark:text-indigo-400"
          >Create an account</a
        >
      </p>
    </app-auth-layout>
  `,
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected email = '';
  protected password = '';
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.login(this.email, this.password);
      await this.router.navigateByUrl(this.route.snapshot.queryParamMap.get('next') ?? '/');
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
