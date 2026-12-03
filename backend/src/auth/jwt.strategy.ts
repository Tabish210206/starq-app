import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { jwtSecret } from '../config/runtime-config';
import { playReviewAccounts, playReviewIssuer } from './play-review-accounts';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private configService: ConfigService, private prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtSecret(configService.get<string>('JWT_SECRET')),
    });
  }

  async validate(payload: any) {
    const reviewMode = this.configService.get('PLAY_REVIEW_MODE') === 'true';
    if (reviewMode !== (payload.iss === playReviewIssuer) ||
        (reviewMode && !playReviewAccounts.some(({ id }) => id === payload.sub))) {
      throw new UnauthorizedException();
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        partnerApplication: { select: { id: true, applicationId: true, status: true } },
      },
    });
    if (!user || user.deletedAt) throw new UnauthorizedException();
    const effectiveRoles = user.roles && user.roles.length > 0 ? user.roles : [user.role];
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      roles: effectiveRoles,
      partnerApplication: user.partnerApplication,
    };
  }
}
