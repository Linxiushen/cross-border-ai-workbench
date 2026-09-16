import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsString } from 'class-validator';
import { SafetyService } from './safety.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

class ScanDto {
  @IsString() text!: string;
}

@ApiTags('safety')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('safety')
export class SafetyController {
  constructor(private readonly safety: SafetyService) {}

  @Post('scan')
  scan(@Body() dto: ScanDto) {
    return this.safety.scan(dto.text);
  }

  @Post('redact')
  redact(@Body() dto: ScanDto) {
    return { original: dto.text, redacted: this.safety.redact(dto.text) };
  }
}
