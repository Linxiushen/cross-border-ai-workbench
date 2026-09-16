import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RunSkillDto {
  @IsOptional() @IsString() @MaxLength(20000)
  input?: string;
}
