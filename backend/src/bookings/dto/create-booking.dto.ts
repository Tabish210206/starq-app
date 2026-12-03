import { IsString, IsArray, IsOptional, IsDateString, IsNotEmpty, MaxLength, IsInt, Min } from 'class-validator';

export class CreateBookingDto {
  @IsString()
  @IsOptional()
  vehicleId?: string;

  @IsString()
  serviceId: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  addonIds?: string[];

  @IsString()
  @IsOptional()
  addressId?: string;

  @IsDateString()
  scheduledAt: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  idempotencyKey?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  pointsToRedeem?: number;

  @IsOptional()
  addressData?: {
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    zipCode?: string;
    latitude?: number;
    longitude?: number;
  };
}
