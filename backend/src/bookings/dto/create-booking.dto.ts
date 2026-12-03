import { IsString, IsArray, IsOptional, IsDateString, IsInt, Min, IsBoolean } from 'class-validator';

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

  /** Explicitly start a distinct booking instead of resuming the open checkout draft. */
  @IsOptional()
  @IsBoolean()
  startNew?: boolean;

  /** The open draft the customer was shown and chose to replace; required with startNew. */
  @IsOptional()
  @IsString()
  replacesBookingId?: string;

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
