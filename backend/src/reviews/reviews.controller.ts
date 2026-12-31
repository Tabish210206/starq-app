import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ReviewsService } from './reviews.service';
import { CreateReviewDto } from './dto/create-review.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@UseGuards(JwtAuthGuard)
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Post()
  createReview(@Request() req, @Body() dto: CreateReviewDto) {
    return this.reviewsService.createReview(req.user.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('pending')
  getPendingReviews(@Request() req: any) {
    return this.reviewsService.getPendingReviews(req.user.id);
  }

  @Get('booking/:bookingId')
  getBookingReview(@Request() req, @Param('bookingId') bookingId: string) {
    return this.reviewsService.getBookingReview(req.user, bookingId);
  }

  @Get('me')
  getMyReviews(@Request() req) {
    return this.reviewsService.getPartnerReviews(req.user.id);
  }

  @Get('partner/:partnerId')
  getPartnerReviews(@Param('partnerId') partnerId: string) {
    return this.reviewsService.getPartnerReviews(partnerId);
  }
}
