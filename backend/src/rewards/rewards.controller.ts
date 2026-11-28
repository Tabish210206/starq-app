import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
  Request,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RewardsService } from './rewards.service';

@UseGuards(JwtAuthGuard)
@Controller('rewards')
export class RewardsController {
  constructor(private readonly rewardsService: RewardsService) {}

  /**
   * GET /api/v1/rewards
   * Canonical endpoint providing full RewardAccount details for the customer app.
   */
  @Get()
  async getRewardAccount(@Request() req: any) {
    const summary = await this.rewardsService.getPointsSummary(req.user.id);
    const history = await this.rewardsService.getPointsHistory(req.user.id, 50);

    return {
      success: true,
      data: {
        total_balance: summary.balance,
        balance: summary.balance,
        expiring_points: summary.expiringPoints,
        expiring_on: summary.expiringOn,
        expired_points_total: summary.expiredPointsTotal,
        transactions: history.history.map((h) => ({
          id: h.id,
          user_id: req.user.id,
          booking_id: h.bookingId,
          points_delta: h.points,
          balance_after: summary.balance,
          description: h.description || (h.points > 0 ? 'Points Earned' : 'Points Spent'),
          created_at: h.createdAt,
        })),
        rewards: [
          {
            id: 'rew_discount_50',
            name: '₹50 Wash Voucher',
            points_cost: 50,
            description: 'Redeem 50 STARQ Points for ₹50 off your doorstep wash',
          },
          {
            id: 'rew_discount_100',
            name: '₹100 Premium Care Voucher',
            points_cost: 100,
            description: 'Redeem 100 STARQ Points for ₹100 off any premium package',
          },
        ],
      },
    };
  }

  /**
   * POST /api/v1/rewards/redeem
   * Endpoint for redeeming rewards.
   */
  @Post('redeem')
  async redeemReward(
    @Request() req: any,
    @Body() body: { reward_id?: string; rewardId?: string; idempotencyKey?: string },
  ) {
    const rewardId = body?.reward_id || body?.rewardId;
    return this.rewardsService.redeemReward(req.user.id, rewardId, body?.idempotencyKey);
  }

  @UseGuards(JwtAuthGuard)
  @Get('redeem-options')
  getRedeemOptions() {
    return {
      success: true,
      rewards: [
        {
          id: 'rew_discount_50',
          name: '₹50 Wash Voucher',
          points_cost: 50,
          description: 'Redeem 50 STARQ Points for ₹50 off your doorstep wash',
        },
        {
          id: 'rew_discount_100',
          name: '₹100 Premium Care Voucher',
          points_cost: 100,
          description: 'Redeem 100 STARQ Points for ₹100 off any premium package',
        },
      ],
    };
  }

  /**
   * GET /api/v1/rewards/summary
   * Returns active points balance, expiring points info, and expired total.
   */
  @Get('summary')
  getSummary(@Request() req: any) {
    return this.rewardsService.getPointsSummary(req.user.id);
  }

  /**
   * GET /api/v1/rewards/balance
   * Alias for points balance summary.
   */
  @Get('balance')
  getBalance(@Request() req: any) {
    return this.rewardsService.getPointsSummary(req.user.id);
  }

  /**
   * GET /api/v1/rewards/history
   * Returns user's points ledger history.
   */
  @Get('history')
  getHistory(
    @Request() req: any,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ) {
    return this.rewardsService.getPointsHistory(req.user.id, limit);
  }

  /**
   * GET /api/v1/rewards/referral-code
   * Gets or generates the authenticated customer's permanent referral code.
   */
  @Get('referral-code')
  getReferralCode(@Request() req: any) {
    return this.rewardsService.getOrCreateReferralCode(req.user.id);
  }

  /**
   * GET /api/v1/rewards/referrals
   * Returns referral performance summary and list of invited referees.
   */
  @Get('referrals')
  getReferrals(@Request() req: any) {
    return this.rewardsService.getReferralSummary(req.user.id);
  }

  /**
   * GET /api/v1/rewards/referral-summary
   * Alias for referral metrics summary.
   */
  @Get('referral-summary')
  getReferralSummary(@Request() req: any) {
    return this.rewardsService.getReferralSummary(req.user.id);
  }
}
