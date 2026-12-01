import { describe, expect, it } from 'vitest';
import { requestPathForLog } from './logger.config';

describe('requestPathForLog', () => {
  it('omits tokens and all query parameters from request logs', () => {
    expect(requestPathForLog('/api/v1/notifications/stream?access_token=secret&resourceId=1'))
      .toBe('/api/v1/notifications/stream');
  });

  it('handles requests without a URL', () => {
    expect(requestPathForLog(undefined)).toBe('/');
  });

  it('does not crash the request logger on a malformed absolute request target', () => {
    expect(requestPathForLog('http://[invalid-host?access_token=secret'))
      .toBe('/[invalid-request-target]');
  });
});
