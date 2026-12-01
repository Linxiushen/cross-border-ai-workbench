#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const entry = new URL('../dist/main.js', import.meta.url);
if (!existsSync(entry)) {
  process.stderr.write('API build is missing. Run pnpm --filter @linkfox/api build first.\n');
  process.exitCode = 1;
} else {
  // Resolve from this file so invocation from another directory cannot select a stale build.
  process.chdir(fileURLToPath(new URL('..', import.meta.url)));
  await import(entry.href);
}
