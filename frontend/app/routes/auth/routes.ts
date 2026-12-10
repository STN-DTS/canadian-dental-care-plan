import type { RouteConfig } from '@react-router/dev/routes';

export const routes = [
  {
    id: 'auth/login',
    file: 'routes/auth/login.ts',
    path: '/auth/login',
  },
  {
    id: 'auth/login-raoidc',
    file: 'routes/auth/login.ts',
    path: '/auth/login/raoidc',
  },
  {
    id: 'auth/callback',
    file: 'routes/auth/callback.ts',
    path: '/auth/callback',
  },
  {
    id: 'auth/callback-raoidc',
    file: 'routes/auth/callback.ts',
    path: '/auth/callback/raoidc',
  },
  {
    id: 'auth/logout',
    file: 'routes/auth/logout.ts',
    path: '/auth/logout',
  },
  {
    id: 'auth/backchannel-logout',
    file: 'routes/auth/backchannel-logout.ts',
    path: '/auth/backchannel-logout',
  },
] as const satisfies RouteConfig;
