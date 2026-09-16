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
});
