import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GeocodingService } from './geocoding.service';

@UseGuards(JwtAuthGuard)
@Controller('geocoding')
export class GeocodingController {
  constructor(private readonly geocoding: GeocodingService) {}

  @Get('search')
  async search(@Request() req, @Query('q') q: string) {
    return { results: await this.geocoding.search(req.user.id, q) };
  }

  @Get('reverse')
  async reverse(@Request() req, @Query('lat') lat: string, @Query('lng') lng: string) {
    return { result: await this.geocoding.reverse(req.user.id, lat, lng) };
  }
}
