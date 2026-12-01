import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class ApprovalNoteDto {
  @IsOptional() @IsString() @MaxLength(2000)
  note?: string;
}
export class ApprovalBatchDto extends ApprovalNoteDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique() @IsUUID(undefined, { each: true })
  ids!: string[];
  @IsIn(['approved', 'rejected'])
  status!: 'approved' | 'rejected';
}
