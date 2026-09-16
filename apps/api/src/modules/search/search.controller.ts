import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { SearchService, SEARCH_TYPES, SearchType } from './search.service';

/**
 * SearchController —— `GET /v1/search`
 *
 * Query params:
 *   q       — needle, required, trimmed, min length 1
 *   types   — comma-separated whitelist subset of SEARCH_TYPES (default = all)
 *   limit   — per-type cap, default 10, hard ceiling 25
 *
 * Returns `{ q, types, took_ms, groups: [{ type, total, items: [...] }] }`.
 *
 * All routes here are concrete (`/search`, `/search/types`) and live in their
 * own module — there is no `/:id` catch-all on this controller, so route
 * ordering vs. other modules is irrelevant.
 */
@ApiTags('search')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  @ApiOperation({ summary: '跨表通用搜索 (drafts / scans / conversations / keywords / asins)' })
  @ApiQuery({ name: 'q', required: true, description: '搜索关键词' })
  @ApiQuery({ name: 'types', required: false, description: '逗号分隔白名单' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async query(
    @CurrentUser() user: AuthUser,
    @Query('q') q = '',
    @Query('types') types?: string,
    @Query('limit') limit?: string,
  ) {
    const needle = (q ?? '').toString().trim();
    if (!needle) {
      return {
        q: '',
        types: SEARCH_TYPES,
        took_ms: 0,
        groups: SEARCH_TYPES.map((t) => ({ type: t, total: 0, items: [] })),
      };
    }
    const wanted = parseTypes(types);
    const lim = clampLimit(limit);
    return this.search.universalSearch(user.tenantId, needle, wanted, lim);
  }

  /** Static reflection endpoint so the frontend can render the filter chips. */
  @Get('types')
  listTypes() {
    return { types: SEARCH_TYPES };
  }
}

/** Parse `?types=draft,scan` into a typed array; falls back to all known types. */
function parseTypes(raw?: string): SearchType[] {
  if (!raw) return [...SEARCH_TYPES];
  const tokens = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean) as SearchType[];
  const wanted = tokens.filter((t): t is SearchType =>
    (SEARCH_TYPES as readonly string[]).includes(t),
  );
  return wanted.length ? wanted : [...SEARCH_TYPES];
}

function clampLimit(raw?: string): number {
  const n = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.min(25, n);
}
