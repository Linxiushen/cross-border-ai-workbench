import { BadRequestException } from '@nestjs/common';

/**
 * Shared SSRF guard for tenant-supplied outbound URLs (webhooks, custom-HTTP/MCP
 * tools, etc.). Blocks the obvious private/loopback/link-local/metadata targets +
 * internal service names by hostname string check.
 *
 * LIMITATION (documented, not fixed here): this does NOT resolve DNS, so a public
 * hostname that resolves to a private IP (DNS rebinding) still gets through. The
 * real defense is egress firewall / allowlist proxy or connect-time resolved-IP
 * validation. This is the cheap layer that catches the direct cases.
 */
const BLOCK_HOST_EXACT = new Set([
  'localhost', '0.0.0.0', '::', '::1', '[::1]',
  // common docker-compose / infra service names on this deployment
  'neptune-api', 'neptune-web', 'neptune-postgres', 'neptune-minio',
  'postgres', 'redis', 'minio', 'metadata.google.internal',
]);

const BLOCK_HOST_SUFFIX = ['.localhost', '.internal', '.local'];

/** True if the host is a literal private/loopback/link-local/CGNAT/metadata IP. */
export function isPrivateIp(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, ''); // strip IPv6 brackets
  // IPv4-mapped IPv6 (::ffff:169.254.169.254) → check the tail
  const mapped = h.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const ip = mapped ? mapped[1] : h;
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254 metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  // IPv6 private/loopback
  if (/^(::1|fc00:|fd00:|fe80:)/i.test(h)) return true;
  return false;
}

/** Throws BadRequestException if the URL is not a public http(s) endpoint. */
export function assertPublicHttpUrl(raw: string, label = 'url'): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestException(`${label} must be a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException(`${label} must use http:// or https://`);
  }
  const host = url.hostname.toLowerCase();
  if (BLOCK_HOST_EXACT.has(host) || BLOCK_HOST_SUFFIX.some((s) => host.endsWith(s))) {
    throw new BadRequestException(`${label} host "${host}" is not allowed (internal/loopback)`);
  }
  if (isPrivateIp(host)) {
    throw new BadRequestException(`${label} host "${host}" is in a private/loopback/metadata range`);
  }
  return url;
}
