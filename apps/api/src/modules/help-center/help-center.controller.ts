import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  findArticle,
  HELP_CATEGORY_LABELS,
  listArticles,
} from './help-articles.seed';

/**
 * Public Help Center.
 *
 *  - GET /help/articles         list of articles grouped by category
 *  - GET /help/articles/:slug   single article body (markdown)
 *
 * Both endpoints are PUBLIC — no JwtAuthGuard. The content is shipped as a
 * TypeScript constant (see help-articles.seed.ts) so we don't need to mount a
 * separate content/ volume in the production container.
 */
@ApiTags('help-center')
@Controller('help')
export class HelpCenterController {
  @Get('articles')
  @ApiOperation({ summary: 'List all help articles grouped by category' })
  list() {
    const articles = listArticles();
    // Group on the server so the frontend stays presentational; sort within
    // each group by updatedAt desc so freshly-edited docs surface first.
    const byCategory = new Map<string, typeof articles>();
    for (const a of articles) {
      const bucket = byCategory.get(a.category) ?? [];
      bucket.push(a);
      byCategory.set(a.category, bucket);
    }
    const categories = Array.from(byCategory.entries()).map(([key, items]) => ({
      key,
      label: HELP_CATEGORY_LABELS[key as keyof typeof HELP_CATEGORY_LABELS] ?? {
        zh: key,
        en: key,
      },
      items: items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }));
    return {
      total: articles.length,
      categories,
    };
  }

  @Get('articles/:slug')
  @ApiOperation({ summary: 'Get a single help article (markdown body)' })
  get(@Param('slug') slug: string) {
    const article = findArticle(slug);
    if (!article) {
      throw new NotFoundException(`help article not found: ${slug}`);
    }
    return article;
  }
}
