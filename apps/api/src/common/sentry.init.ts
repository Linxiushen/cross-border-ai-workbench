import * as Sentry from '@sentry/node';
import { Logger } from '@nestjs/common';

const log = new Logger('Sentry');

export function initSentry() {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) {
    log.log('SENTRY_DSN not set — Sentry disabled');
    return;
  }
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    release: process.env.npm_package_version,
  });
  log.log(`Sentry initialized: ${dsn.slice(0, 32)}...`);
}
