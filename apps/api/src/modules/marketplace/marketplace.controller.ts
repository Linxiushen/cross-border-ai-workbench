import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { MarketplaceService } from './marketplace.service';

class ListMarketplaceQuery {
  @IsOptional()
  @IsIn(['workflow', 'prompt', 'custom_mcp'])
  type?: 'workflow' | 'prompt' | 'custom_mcp';

  @IsOptional()
  @IsString()
  @Length(1, 24)
  tag?: string;

  @IsOptional()
  @IsString()
  @Length(1, 80)
  q?: string;
}

class PublishMarketplaceDto {
  @IsIn(['workflow', 'prompt', 'custom_mcp'])
  listingType!: 'workflow' | 'prompt' | 'custom_mcp';

  @IsUUID()
  srcResourceId!: string;

  @IsOptional()
  @IsString()
  @Length(1, 120)
  nameOverride?: string;

  @IsOptional()
  @IsString()
  @Length(0, 1000)
  descriptionOverride?: string;

  @IsOptional()
  @IsArray()
  tags?: string[];

  @IsOptional()
  @IsString()
  @Length(1, 8)
  icon?: string;

  @IsOptional()
  @IsString()
  @Length(1, 80)
  authorName?: string;
}

/**
 * /marketplace ── public-ish gallery of workflows / prompts / custom MCP tools.
 *
 *  - GET /marketplace        list published items (tenants browse)
 *  - GET /marketplace/:id    detail
 *  - POST /marketplace/publish              owner publishes a local resource
 *  - POST /marketplace/:id/install          install into caller's tenant
 *  - POST /marketplace/:id/unpublish        owner archives
 *
 * Everything is JWT-guarded — there is no truly anonymous browsing for now
 * because we want the install button to "just work" on the same page.
 */
@ApiTags('marketplace')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('marketplace')
export class MarketplaceController {
  constructor(private readonly marketplace: MarketplaceService) {}

  @Get()
  @ApiOperation({ summary: 'Browse published marketplace listings' })
  list(@Query() query: ListMarketplaceQuery) {
    return this.marketplace.list({
      type: query.type,
      tag: query.tag,
      q: query.q,
    });
  }

  @Post('publish')
  @ApiOperation({ summary: 'Publish a local resource to the marketplace' })
  publish(@CurrentUser() user: AuthUser, @Body() dto: PublishMarketplaceDto) {
    return this.marketplace.publish({
      srcTenantId: user.tenantId,
      actorUserId: user.userId,
      listingType: dto.listingType,
      srcResourceId: dto.srcResourceId,
      nameOverride: dto.nameOverride,
      descriptionOverride: dto.descriptionOverride,
      tags: dto.tags,
      icon: dto.icon,
      authorName: dto.authorName,
    });
  }

  // ── note: route order — declare specific routes BEFORE the `/:id` param route
  // or they'll be swallowed by `:id` (see custom-mcp.controller for the same pattern).

  @Post(':id/install')
  @ApiOperation({ summary: 'Install a listing into the caller tenant (copy)' })
  install(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.marketplace.install(id, user.tenantId, user.userId);
  }

  @Post(':id/unpublish')
  @ApiOperation({ summary: 'Archive a listing (only the source tenant)' })
  unpublish(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.marketplace.unpublish(id, user.tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single marketplace listing' })
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.marketplace.get(id, user.tenantId);
  }
}
