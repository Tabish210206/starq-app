import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { JwtService } from '@nestjs/jwt';
import { OtpPurpose, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { SocialLoginDto } from './dto/social-login.dto';
import { OtpLoginDto, SendOtpDto, VerifyOtpDto } from './dto/otp.dto';

import { playReviewAccounts } from './play-review-accounts';
import { OtpService } from './otp/otp.service';
import { normalizeIndianPhone, phoneLookupVariants } from './phone.util';
import {
  normalizeReferralCode,
  isValidReferralCodeFormat,
  generateRandomReferralCode,
} from '../rewards/referral-code.util';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private otpService: OtpService,
  ) {}

  private get otpRequired() {
    return (process.env.OTP_REQUIRED ?? 'true').toLowerCase() !== 'false';
  }

  private findUserByPhone(normalized: string) {
    return this.prisma.user.findFirst({ where: { phone: { in: phoneLookupVariants(normalized) } } });
  }

  async sendOtp(dto: SendOtpDto, ip: string) {
    if (process.env.PLAY_REVIEW_MODE === 'true') {
      throw new ServiceUnavailableException('Use the email and password provided for Play review.');
    }
    const phone = normalizeIndianPhone(dto.phone);
    if (!phone) throw new BadRequestException('Enter a valid 10-digit Indian mobile number');

    const existing = await this.findUserByPhone(phone);
    if (dto.purpose === 'REGISTER' && existing) {
      throw new ConflictException('This mobile number is already registered. Please sign in.');
    }
    if (dto.purpose === 'LOGIN' && !existing) {
      throw new NotFoundException('No account found with this mobile number. Please create an account.');
    }
    const purpose = dto.purpose ?? (existing ? OtpPurpose.LOGIN : OtpPurpose.REGISTER);
    return this.otpService.send(phone, purpose, ip);
  }

  async loginWithOtp(dto: OtpLoginDto) {
    const phone = normalizeIndianPhone(dto.phone);
    if (!phone) throw new BadRequestException('Enter a valid 10-digit Indian mobile number');
    const user = await this.findUserByPhone(phone);
    if (!user) throw new NotFoundException('No account found with this mobile number');

    await this.otpService.verify(phone, OtpPurpose.LOGIN, dto.otp);

    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        phoneVerified: true,
        ...(user.referralCode ? {} : { referralCode: generateRandomReferralCode() }),
      },
      include: {
        partnerApplication: { select: { id: true, applicationId: true, status: true, rejectionReason: true } },
        partnerProfile: { select: { id: true, isActive: true, status: true } },
      },
    });
    return this.generateTokens(updated);
  }

  async verifyOtp(dto: VerifyOtpDto) {
    const phone = normalizeIndianPhone(dto.phone);
    if (!phone) throw new BadRequestException('Enter a valid 10-digit Indian mobile number');

    let user = await this.findUserByPhone(phone);
    await this.otpService.verify(phone, user ? OtpPurpose.LOGIN : OtpPurpose.REGISTER, dto.otp);
    if (!user) {
      const candidateCode = generateRandomReferralCode();
      const generatedEmail = dto.email && dto.email.trim().length > 0
        ? dto.email.trim().toLowerCase()
        : `${phone}@phone.starq.app`;

      user = await this.prisma.user.create({
        data: {
          phone,
          phoneVerified: true,
          email: generatedEmail,
          fullName: dto.fullName?.trim() || 'STARQ Customer',
          role: 'CUSTOMER',
          roles: ['CUSTOMER'],
          referralCode: candidateCode,
        },
        include: {
          partnerApplication: { select: { id: true, applicationId: true, status: true, rejectionReason: true } },
          partnerProfile: { select: { id: true, isActive: true, status: true } },
        },
      });
    } else if (!user.phoneVerified) {
      try {
        const updated = await this.prisma.user.update({
          where: { id: user.id },
          data: { phoneVerified: true },
          include: {
            partnerApplication: { select: { id: true, applicationId: true, status: true, rejectionReason: true } },
            partnerProfile: { select: { id: true, isActive: true, status: true } },
          },
        });
        if (updated) user = updated;
      } catch (_) {}
    }

    return this.generateTokens(user);
  }

  async switchMode(userId: string, targetRole: 'CUSTOMER' | 'PARTNER') {
    if (targetRole !== 'CUSTOMER' && targetRole !== 'PARTNER') {
      throw new BadRequestException('Choose Customer Mode or Partner Mode');
    }
    if (process.env.PLAY_REVIEW_MODE === 'true' && userId !== playReviewAccounts.find(({ role }) => role === 'PARTNER')?.id) {
      throw new ForbiddenException('Only the partner fixture can switch modes');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        partnerApplication: { select: { id: true, applicationId: true, status: true } },
        partnerProfile: { select: { id: true, isActive: true, status: true } },
      },
    });

    if (!user) throw new NotFoundException('User not found');

    if (targetRole === 'PARTNER') {
      const isApproved =
        (Array.isArray(user.roles) && user.roles.includes('PARTNER')) ||
        user.partnerApplication?.status === 'APPROVED' ||
        user.partnerProfile != null;

      if (!isApproved) {
        throw new ForbiddenException('Your Service Partner application has not been approved yet.');
      }

      if (user.partnerProfile && user.partnerProfile.isActive === false) {
        throw new ForbiddenException('Your partner account has been deactivated. Please contact support.');
      }
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { role: targetRole },
      include: {
        partnerApplication: { select: { id: true, applicationId: true, status: true } },
        partnerProfile: { select: { id: true, isActive: true, status: true } },
      },
    });

    return this.generateTokens(updated);
  }


  async register(dto: RegisterDto) {
    if (process.env.PLAY_REVIEW_MODE === 'true') {
      throw new ServiceUnavailableException('Use the email and password provided for Play review.');
    }
    const normalizedPhone = dto.phone ? normalizeIndianPhone(dto.phone) : null;
    if (dto.phone && !normalizedPhone) {
      throw new BadRequestException('Enter a valid 10-digit Indian mobile number');
    }
    if (this.otpRequired && !normalizedPhone) {
      throw new BadRequestException('Mobile number is required');
    }
    dto.phone = normalizedPhone ?? undefined;

    const existingUser = await this.prisma.user.findFirst({
      where: {
        OR: [
          { email: dto.email.trim().toLowerCase() },
          ...(normalizedPhone ? [{ phone: { in: phoneLookupVariants(normalizedPhone) } }] : []),
        ],
      },
    });
    if (existingUser) {
      throw new ConflictException('Email or phone already in use');
    }

    // 1. Referral validation (if code is provided)
    let referrer: { id: string; email: string; phone: string | null } | null = null;
    let normalizedCode: string | null = null;

    if (dto.referralCode && dto.referralCode.trim().length > 0) {
      normalizedCode = normalizeReferralCode(dto.referralCode);

      if (!isValidReferralCodeFormat(normalizedCode)) {
        throw new BadRequestException(
          'Invalid referral code format. Code should start with STARQ (e.g. STARQ123)',
        );
      }

      referrer = await this.prisma.user.findUnique({
        where: { referralCode: normalizedCode },
        select: { id: true, email: true, phone: true },
      });

      if (!referrer) {
        throw new BadRequestException('Invalid or non-existent referral code');
      }

      // Check self-referral
      const isSelfEmail = dto.email.trim().toLowerCase() === referrer.email.trim().toLowerCase();
      const isSelfPhone = dto.phone && referrer.phone && dto.phone.trim() === referrer.phone.trim();
      if (isSelfEmail || isSelfPhone) {
        throw new BadRequestException('You cannot use your own referral code');
      }
    }

    let phoneVerified = false;
    if (this.otpRequired) {
      if (!dto.otp) throw new BadRequestException('Please verify your mobile number with OTP');
      await this.otpService.verify(normalizedPhone, 'REGISTER', dto.otp);
      phoneVerified = true;
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);

    // 2. Atomic user registration and referral record creation
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const candidateReferralCode = generateRandomReferralCode();
        const newUser = await tx.user.create({
          data: {
            email: dto.email.trim().toLowerCase(),
            password: hashedPassword,
            fullName: dto.fullName.trim(),
            phone: normalizedPhone,
            phoneVerified,
            referralCode: candidateReferralCode,
          },
        });

        if (referrer && normalizedCode) {
          await tx.referral.create({
            data: {
              referrerId: referrer.id,
              refereeId: newUser.id,
              referralCode: normalizedCode,
              status: 'PENDING',
            },
          });
        }

        return newUser;
      });

      return this.generateTokens(user);
    } catch (err: any) {
      if (err instanceof ConflictException || err instanceof BadRequestException) {
        throw err;
      }
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const target = (err.meta as any)?.target;
        if (Array.isArray(target) && target.includes('email')) {
          throw new ConflictException('Email already in use');
        }
        if (Array.isArray(target) && target.includes('phone')) {
          throw new ConflictException('Phone already in use');
        }
        if (Array.isArray(target) && target.includes('refereeId')) {
          throw new ConflictException('A referral already exists for this customer');
        }
      }
      throw err;
    }
  }

  async login(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    const fixture = playReviewAccounts.find((account) => account.email === email);
    const reviewMode = process.env.PLAY_REVIEW_MODE === 'true';
    if (reviewMode !== !!fixture) throw new UnauthorizedException('Invalid credentials');
    let user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !user.password || (fixture && user.id !== fixture.id)) throw new UnauthorizedException('Invalid credentials');
    
    const isValid = await bcrypt.compare(dto.password, user.password);
    if (!isValid) throw new UnauthorizedException('Invalid credentials');
    
    if (!user.referralCode) {
      const candidateCode = generateRandomReferralCode();
      try {
        const updated = await this.prisma.user.update({
          where: { id: user.id },
          data: { referralCode: candidateCode },
        });
        if (updated?.referralCode) {
          user.referralCode = updated.referralCode;
        }
      } catch (_) {
        try {
          const recheck = await this.prisma.user.findUnique({ where: { id: user.id } });
          if (recheck?.referralCode) {
            user.referralCode = recheck.referralCode;
          }
        } catch (_) {}
      }
    }

    return this.generateTokens(user);
  }

  async socialLogin(dto: SocialLoginDto) {
    const identity = await this.resolveSocialIdentity(dto);
    const existingSocial = await this.prisma.user.findUnique({ where: { email: identity.email } });
    if (existingSocial && (existingSocial.deletedAt || existingSocial.role !== 'CUSTOMER')) {
      throw new UnauthorizedException('Use your staff credentials to sign in');
    }
    let user = existingSocial;
    if (!user) {
      const candidateCode = generateRandomReferralCode();
      user = await this.prisma.user.create({
        data: {
          email: identity.email,
          fullName: identity.fullName,
          role: 'CUSTOMER',
          referralCode: candidateCode,
        }
      });
    } else if (!user.referralCode) {
      const candidateCode = generateRandomReferralCode();
      try {
        const updated = await this.prisma.user.update({
          where: { id: user.id },
          data: { referralCode: candidateCode },
        });
        if (updated?.referralCode) {
          user.referralCode = updated.referralCode;
        }
      } catch (_) {
        try {
          const recheck = await this.prisma.user.findUnique({ where: { id: user.id } });
          if (recheck?.referralCode) {
            user = recheck;
          }
        } catch (_) {}
      }
    }
    return this.generateTokens(user);
  }

  private async resolveSocialIdentity(dto: SocialLoginDto): Promise<{ email: string; fullName: string }> {
    if (dto.provider?.toLowerCase() === 'google' && dto.idToken) {
      return this.verifyGoogleIdToken(dto.idToken);
    }
    // SECURITY: trusting a client-sent email lets anyone sign in as anyone; local development only.
    if ((process.env.ALLOW_INSECURE_SOCIAL_LOGIN ?? 'false').toLowerCase() === 'true' && dto.email) {
      return { email: dto.email.trim().toLowerCase(), fullName: dto.fullName?.trim() || 'STARQ User' };
    }
    throw new BadRequestException('Social sign-in is not available. Please use mobile OTP or email.');
  }

  private async verifyGoogleIdToken(idToken: string): Promise<{ email: string; fullName: string }> {
    // GOOGLE_OAUTH_CLIENT_IDS: comma-separated OAuth client IDs the token may be issued for
    // (the Web client ID the app passes as serverClientId).
    const allowedAudiences = (process.env.GOOGLE_OAUTH_CLIENT_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedAudiences.length === 0) {
      throw new BadRequestException('Google sign-in is not configured on the server.');
    }
    let claims: Record<string, any>;
    try {
      const res = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      );
      if (!res.ok) throw new Error(`tokeninfo ${res.status}`);
      claims = (await res.json()) as Record<string, any>;
    } catch (_) {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
    const issuerOk = claims.iss === 'accounts.google.com' || claims.iss === 'https://accounts.google.com';
    const notExpired = Number(claims.exp) * 1000 > Date.now();
    const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
    if (!issuerOk || !notExpired || !allowedAudiences.includes(claims.aud) || !claims.email || !emailVerified) {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
    return {
      email: String(claims.email).trim().toLowerCase(),
      fullName: String(claims.name || claims.given_name || String(claims.email).split('@')[0]).trim(),
    };
  }

  private generateTokens(user: any) {
    if (!user) {
      throw new InternalServerErrorException('User is required to generate tokens');
    }
    if (user.deletedAt) throw new UnauthorizedException();
    const roles: string[] = Array.isArray(user.roles) && user.roles.length > 0
      ? user.roles
      : [user.role || 'CUSTOMER'];

    const payload = { sub: user.id, email: user.email, role: user.role, roles };
    const responseUser: any = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      phone: user.phone ?? null,
      referralCode: user.referralCode ?? null,
    };

    if (user.phoneVerified !== undefined) {
      responseUser.phoneVerified = user.phoneVerified;
    }
    if (user.roles !== undefined) {
      responseUser.roles = user.roles;
    }
    if (user.partnerApplication !== undefined) {
      responseUser.partnerApplication = user.partnerApplication;
    }

    return {
      accessToken: this.jwtService.sign(payload),
      user: responseUser,
    };
  }
}
