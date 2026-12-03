import { Role } from '@prisma/client';

export const playReviewAccounts = [
  { id: 'play-review-customer', email: 'customer@review.starq.invalid', fullName: 'Play Review Customer', role: Role.CUSTOMER, roles: [Role.CUSTOMER] },
  { id: 'play-review-partner', email: 'partner@review.starq.invalid', fullName: 'Play Review Partner', role: Role.PARTNER, roles: [Role.CUSTOMER, Role.PARTNER] },
  { id: 'play-review-admin', email: 'admin@review.starq.invalid', fullName: 'Play Review Admin', role: Role.ADMIN, roles: [Role.ADMIN] },
];

export const playReviewIssuer = 'starq-play-review';
