import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export const COMPLAINT_CATEGORIES = ['SERVICE_QUALITY', 'PAYMENT', 'REFUND', 'PARTNER_BEHAVIOUR', 'VEHICLE_DAMAGE', 'DELAY', 'APP_ISSUE', 'OTHER'];

export class CreateComplaintDto {
  @IsString()
  @IsIn(COMPLAINT_CATEGORIES)
  category: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  subject: string;

  @IsString()
  @MinLength(10, { message: 'Please describe the issue in at least 10 characters' })
  @MaxLength(2000)
  description: string;

  @IsString()
  @IsOptional()
  bookingId?: string;
}

export class UpdateComplaintDto {
  @IsString()
  @IsOptional()
  @IsIn(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'])
  status?: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  adminNotes?: string;
}
