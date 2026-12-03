import { JwtService } from '@nestjs/jwt';
import { NextFunction, Request, Response } from 'express';
import { Environment, playReviewUpstream } from '../config/runtime-config';
import { playReviewAccounts, playReviewIssuer } from './play-review-accounts';

const prefix = '/api/v1';
const loginPath = prefix + '/auth/login';
const switchModePath = prefix + '/auth/switch-mode';
const reviewReads = /^\/api\/v1\/(?:auth\/me|bookings(?:\/[\w-]+)?|partners\/(?:me(?:\/reviews)?|bookings)|admin\/(?:stats|bookings(?:\/[\w-]+)?|partners|complaints|partner-applications))$/;

export function playReviewRouting(env: Environment) {
  const upstream = playReviewUpstream(env);
  const jwt = new JwtService();

  function fixtureId(token: string): string | undefined {
    try {
      const { sub, exp } = jwt.verify(token, {
        secret: upstream!.secret, issuer: playReviewIssuer, algorithms: ['HS256'],
      });
      if (typeof exp === 'number' && playReviewAccounts.some(({ id }) => id === sub)) return sub;
    } catch {
      return undefined;
    }
  }

  return async (req: Request, res: Response, next: NextFunction) => {
    const login = req.method === 'POST' && req.path === loginPath;
    const switchMode = req.method === 'POST' && req.path === switchModePath;
    const allowed = switchMode || (req.method === 'GET' && reviewReads.test(req.path));

    if (env.PLAY_REVIEW_MODE === 'true') {
      if (login || allowed || (req.method === 'GET' && req.path === prefix + '/health')) return next();
      res.sendStatus(403);
      return;
    }
    if (!upstream) return next();

    const email = login && typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const loginFixture = playReviewAccounts.find((account) => account.email === email);
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const sessionFixture = token ? fixtureId(token) : undefined;
    const expectedId = loginFixture?.id ?? sessionFixture;
    if (!expectedId) return next();
    if (!loginFixture && !allowed) {
      res.sendStatus(403);
      return;
    }

    const target = new URL(req.path, upstream.origin);
    target.search = new URL(req.originalUrl, upstream.origin).search;
    const headers: Record<string, string> = {};
    let body: string | undefined;
    if (loginFixture) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify({ email, password: req.body.password });
    } else {
      headers.authorization = `Bearer ${token}`;
      if (switchMode) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify({ role: req.body?.role });
      }
    }

    try {
      const response = await fetch(target, {
        method: req.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        res.sendStatus(response.status < 500 ? response.status : 503);
        return;
      }
      const data = await response.json();
      if ((login || switchMode) && (typeof data?.accessToken !== 'string' ||
          fixtureId(data.accessToken) !== expectedId || data.user?.id !== expectedId)) {
        res.sendStatus(503);
        return;
      }
      res.set('Cache-Control', 'no-store').status(response.status).json(data);
    } catch {
      res.sendStatus(503);
    }
  };
}
