import { Routes } from '@angular/router';
import { authGuard, guestGuard } from './core/auth.guard';
import { Shell } from './layout/shell';

export const routes: Routes = [
  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () => import('./features/auth/login').then((m) => m.Login),
  },
  {
    path: 'register',
    canActivate: [guestGuard],
    loadComponent: () => import('./features/auth/register').then((m) => m.Register),
  },
  {
    // Open to everyone: the page itself handles signed-in and signed-out visitors.
    path: 'invite/:token',
    loadComponent: () => import('./features/auth/invite').then((m) => m.Invite),
  },
  {
    path: '',
    component: Shell,
    canActivate: [authGuard],
    children: [
      {
        path: '',
        pathMatch: 'full',
        loadComponent: () => import('./features/overview/overview').then((m) => m.Overview),
      },
      {
        path: 'applications',
        loadComponent: () =>
          import('./features/applications/applications-list').then((m) => m.ApplicationsList),
      },
      {
        path: 'applications/:id',
        loadComponent: () =>
          import('./features/applications/application-detail').then((m) => m.ApplicationDetail),
      },
      {
        path: 'queues',
        loadComponent: () => import('./features/queues/queues-list').then((m) => m.QueuesList),
      },
      {
        path: 'queues/:id',
        loadComponent: () => import('./features/queues/queue-detail').then((m) => m.QueueDetail),
      },
      {
        path: 'jobs',
        loadComponent: () => import('./features/jobs/jobs-list').then((m) => m.JobsList),
      },
      {
        path: 'jobs/:id',
        loadComponent: () => import('./features/jobs/job-detail').then((m) => m.JobDetail),
      },
      {
        path: 'workers',
        loadComponent: () => import('./features/workers/workers-list').then((m) => m.WorkersList),
      },
      {
        path: 'workers/:id',
        loadComponent: () => import('./features/workers/worker-detail').then((m) => m.WorkerDetail),
      },
      {
        path: 'schedules',
        loadComponent: () =>
          import('./features/schedules/schedules-list').then((m) => m.SchedulesList),
      },
      {
        path: 'schedules/:id',
        loadComponent: () =>
          import('./features/schedules/schedule-detail').then((m) => m.ScheduleDetail),
      },
      {
        path: 'dead-letter',
        loadComponent: () => import('./features/dead-letter/dead-letter').then((m) => m.DeadLetter),
      },
      {
        path: 'settings',
        loadComponent: () => import('./features/settings/settings').then((m) => m.Settings),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
