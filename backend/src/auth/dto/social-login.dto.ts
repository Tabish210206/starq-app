import { IsEmail, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class SocialLoginDto {
  @IsString()
  @IsNotEmpty()
  provider: string;

  // Google ID token from the app's Google Sign-In; identity is taken from it, not from email/fullName.
  @IsString()
  @IsOptional()
  idToken?: string;

  @IsEmail()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  fullName?: string;

  @IsString()
  @IsOptional()
  providerId?: string;
}
