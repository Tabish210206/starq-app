import { Module, Global } from '@nestjs/common';
import { PrivateStorageService } from './private-storage.service';
import { PhotoRetentionService } from './photo-retention.service';

@Global()
@Module({
  providers: [PrivateStorageService, PhotoRetentionService],
  exports: [PrivateStorageService, PhotoRetentionService],
})
export class StorageModule {}
