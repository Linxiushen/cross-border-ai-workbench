import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateDsarRequestDto {
  @IsEmail()
  @MaxLength(320)
  subjectEmail!: string;

  @IsIn(['export', 'delete', 'rectify'])
  type!: 'export' | 'delete' | 'rectify';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

export class RejectDsarRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;
}
