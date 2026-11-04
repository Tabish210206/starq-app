import { Body, Controller, Get, Post, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ComplaintsService } from './complaints.service';
import { CreateComplaintDto } from './complaints.dto';

@UseGuards(JwtAuthGuard)
@Controller('complaints')
export class ComplaintsController {
  constructor(private readonly complaints: ComplaintsService) {}

  @Post()
  create(@Request() req, @Body() dto: CreateComplaintDto) {
    return this.complaints.create(req.user.id, dto);
  }

  @Get()
  mine(@Request() req) {
    return this.complaints.listMine(req.user.id);
  }
}
