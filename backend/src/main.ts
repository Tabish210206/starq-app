import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { join } from 'path';
import { playReviewRouting } from './auth/play-review-routing';
import { trustProxy } from './config/runtime-config';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  
  app.setGlobalPrefix('api/v1');
  app.set('trust proxy', trustProxy(process.env));

  // Public legal pages (privacy policy, account deletion) linked from the Play Store listing: /legal/*.html
  app.useStaticAssets(join(__dirname, '..', 'public', 'legal'), { prefix: '/legal/' });
  
  // Security Headers
  app.use(helmet());

  // CORS Configuration
  const isProd = process.env.NODE_ENV === 'production';
  let corsOrigin: string | string[] = '*';
  
  if (isProd) {
    if (process.env.CORS_ORIGIN) {
      corsOrigin = process.env.CORS_ORIGIN.split(',').map(o => o.trim());
    } else {
      corsOrigin = []; // In strict production without CORS_ORIGIN, disallow all web origins. Native apps bypass this.
    }
  }

  app.enableCors({
    origin: corsOrigin,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
  });

  if (process.env.PLAY_REVIEW_ORIGIN || process.env.PLAY_REVIEW_MODE === 'true') {
    app.useBodyParser('json');
    app.use(playReviewRouting(process.env));
  }
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));

  if (!isProd) {
    const config = new DocumentBuilder()
      .setTitle('STARQ API')
      .setDescription('STARQ Backend Foundation API')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');
  console.log(`STARQ API running on port ${port}`);
}
bootstrap();
