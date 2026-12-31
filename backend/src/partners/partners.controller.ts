import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  UseGuards,
  Request,
  UseInterceptors,
  UploadedFiles,
  UploadedFile,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { PartnersService } from './partners.service';
import { ReviewsService } from '../reviews/reviews.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UpdatePartnerStatusDto } from './dto/update-partner.dto';
import { ApplyPartnerDto } from './dto/apply-partner.dto';

@UseGuards(JwtAuthGuard)
@Controller('partners')
export class PartnersController {
  constructor(
    private readonly partnersService: PartnersService,
    private readonly reviewsService: ReviewsService,
  ) {}

  @Post('upload-document')
  @UseInterceptors(FileInterceptor('file'))
  uploadDocument(
    @Request() req,
    @Body('documentType') documentType: 'photo' | 'id-proof',
    @UploadedFile()
    file: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    return this.partnersService.uploadDocument(req.user.id, documentType, file);
  }

  @Post('apply')
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'profilePhoto', maxCount: 1 },
      { name: 'idDocument', maxCount: 1 },
    ]),
  )
  apply(
    @Request() req,
    @Body() body: ApplyPartnerDto,
    @UploadedFiles()
    files: {
      profilePhoto?: Array<{ buffer: Buffer; originalname: string; mimetype: string }>;
      idDocument?: Array<{ buffer: Buffer; originalname: string; mimetype: string }>;
    },
  ) {
    const photo = files?.profilePhoto?.[0];
    const doc = files?.idDocument?.[0];
    return this.partnersService.applyPartner(req.user.id, body, photo, doc);
  }

  @Get('application-status')
  getApplicationStatus(@Request() req) {
    return this.partnersService.getApplicationStatus(req.user.id);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Get('me')
  getMe(@Request() req) {
    return this.partnersService.getMe(req.user.id);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Get('me/reviews')
  getMyReviews(@Request() req) {
    return this.reviewsService.getPartnerReviews(req.user.id);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Patch('status')
  updateStatus(@Request() req, @Body() body: UpdatePartnerStatusDto) {
    return this.partnersService.updateStatus(req.user.id, body.status);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Get('bookings')
  getAssignedBookings(@Request() req) {
    return this.partnersService.getAssignedBookings(req.user.id);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Post('bookings/:id/before-photo')
  @UseInterceptors(FileInterceptor('photo'))
  uploadBeforePhoto(
    @Request() req,
    @Param('id') bookingId: string,
    @UploadedFile()
    photo: { buffer: Buffer; originalname: string; mimetype: string },
    @Body('capturedAt') capturedAt?: string,
  ) {
    return this.partnersService.uploadBeforeServicePhoto(req.user.id, bookingId, photo, capturedAt);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Post('bookings/:id/after-photo')
  @UseInterceptors(FileInterceptor('photo'))
  uploadAfterPhoto(
    @Request() req,
    @Param('id') bookingId: string,
    @UploadedFile()
    photo: { buffer: Buffer; originalname: string; mimetype: string },
    @Body('capturedAt') capturedAt?: string,
  ) {
    return this.partnersService.uploadAfterServicePhoto(req.user.id, bookingId, photo, capturedAt);
  }

  @Get('bookings/:id/photos-status')
  async getPhotosStatus(@Request() req, @Param('id') bookingId: string) {
    await this.partnersService.assertCanViewPhotos(req.user, bookingId);
    return this.partnersService.getBookingPhotosStatus(bookingId);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Get('bookings/:id/before-photo-status')
  async getBeforePhotoStatus(@Request() req, @Param('id') bookingId: string) {
    await this.partnersService.assertCanViewPhotos(req.user, bookingId);
    return this.partnersService.getBeforeServicePhotoStatus(req.user.id, bookingId);
  }

  @Get('bookings/:id/photos/:filename')
  async getPhotoFile(
    @Request() req,
    @Param('id') bookingId: string,
    @Param('filename') filename: string,
    @Res() res: Response,
  ) {
    const photo = await this.partnersService.getBookingPhotoFile(req.user, bookingId, filename);
    res.setHeader('Content-Type', photo.mimeType);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(photo.filePath);
  }

  @Get('bookings/:id/before-photo')
  async getBeforePhoto(
    @Request() req,
    @Param('id') bookingId: string,
    @Res() res: Response,
  ) {
    await this.partnersService.assertCanViewPhotos(req.user, bookingId);
    const photo = await this.partnersService.getBeforeServicePhotoFile(bookingId);
    res.setHeader('Content-Type', photo.mimeType);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(photo.filePath);
  }


  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Patch('bookings/:id/status')
  updateBookingStatus(@Request() req, @Param('id') bookingId: string, @Body('status') status: string) {
    return this.partnersService.updateBookingStatus(req.user.id, bookingId, status as any);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Patch('bookings/:id/reject')
  rejectBooking(@Request() req, @Param('id') bookingId: string, @Body('reason') reason?: string) {
    return this.partnersService.rejectBooking(req.user.id, bookingId, reason);
  }

  @UseGuards(RolesGuard)
  @Roles('PARTNER')
  @Patch('location')
  updateLocation(@Request() req, @Body() body: any) {
    return this.partnersService.updateLocation(req.user.id, body);
  }
}
