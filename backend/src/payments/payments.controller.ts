import {
  Controller,
  Post,
  Get,
  Param,
  Headers,
  Req,
  Request,
  BadRequestException,
  Body,
  RawBodyRequest,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import { Request as ExpressRequest } from 'express';
import { PaymentsService } from './payments.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get('config')
  config() {
    return this.paymentsService.getPublicConfig();
  }

  @UseGuards(JwtAuthGuard)
  @Get('history')
  history(@Request() req) {
    return this.paymentsService.history(req.user.id);
  }

  @Post('webhook')
  @HttpCode(200)
  async webhook(
    @Req() req: RawBodyRequest<ExpressRequest>,
    @Headers('x-razorpay-signature') signature?: string,
  ) {
    if (!signature || signature.trim() === '') {
      throw new BadRequestException('Missing x-razorpay-signature header');
    }
    const rawBody = req.rawBody;
    if (!rawBody || (Buffer.isBuffer(rawBody) && rawBody.length === 0)) {
      throw new BadRequestException('Raw request body is unavailable for signature verification');
    }
    if (!this.paymentsService.verifySignature(rawBody, signature)) {
      throw new BadRequestException('Invalid signature');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid webhook JSON payload');
    }
    return this.paymentsService.handleWebhook(payload);
  }

  @UseGuards(JwtAuthGuard)
  @Post('verify')
  @HttpCode(200)
  async verify(
    @Request() req,
    @Body() body: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
  ) {
    return this.paymentsService.verifyPayment(
      req.user.id,
      body?.razorpay_order_id,
      body?.razorpay_payment_id,
      body?.razorpay_signature,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('retry/:bookingId')
  @HttpCode(200)
  retry(@Request() req, @Param('bookingId') bookingId: string) {
    return this.paymentsService.retryOrder(req.user.id, bookingId);
  }
}
