import { IsBoolean, IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export class CreatePartnerDto {
  @IsString()
  @IsNotEmpty()
  fullName: string;

  @IsEmail()
  email: string;

  @IsString()
  @IsNotEmpty()
  phone: string;

  @IsString()
  @MinLength(6)
  password: string;

  @IsString()
  @IsOptional()
  serviceArea?: string;
}

export class UpdatePartnerAdminDto {
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsString()
  @IsOptional()
  @IsIn(['AVAILABLE', 'BUSY', 'OFFLINE'])
  status?: 'AVAILABLE' | 'BUSY' | 'OFFLINE';

  @IsString()
  @IsOptional()
  serviceArea?: string;
}
