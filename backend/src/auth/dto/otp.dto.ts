import { IsIn, IsNotEmpty, IsString, Length } from 'class-validator';

export class SendOtpDto {
  @IsString()
  @IsNotEmpty()
  phone: string;

  @IsString()
  @IsIn(['REGISTER', 'LOGIN'])
  purpose: 'REGISTER' | 'LOGIN';
}

export class OtpLoginDto {
  @IsString()
  @IsNotEmpty()
  phone: string;

  @IsString()
  @Length(6, 6)
  otp: string;
}
