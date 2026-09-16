import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { AttributionService } from './attribution.service';

class TrackDto {
  @IsString() visitorId!: string;
  @IsString() event!: string;
  @IsOptional() @IsString() utmSource?: string;
  @IsOptional() @IsString() utmMedium?: string;
  @IsOptional() @IsString() utmCampaign?: string;
  @IsOptional() @IsString() utmContent?: string;
  @IsOptional() @IsString() referer?: string;
  @IsOptional() @IsString() landingPath?: string;
}

@ApiTags('attribution')
@Controller('attribution')
export class AttributionController {
  constructor(private readonly attr: AttributionService) {}

  @Post('track')
  track(@Body() dto: TrackDto) {
    return this.attr.track(dto, dto.event);
  }

  @Get('funnel')
  funnel(@Query('days') days?: string) {
    return this.attr.funnelBySource(days ? parseInt(days) : 30);
  }
}
