import { AccountDeletionService } from '../src/auth/account-deletion.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PrivateStorageService } from '../src/storage/private-storage.service';

async function main() {
  const [accountId, ...extra] = process.argv.slice(2);
  if (!accountId || extra.length) throw new Error('Usage: delete-account.ts <verified-account-id>');
  if (!process.env.DATABASE_URL || !process.env.SECURE_DOCS_DIR) {
    throw new Error('Set DATABASE_URL and SECURE_DOCS_DIR to the environment that owns the account.');
  }
  const prisma = new PrismaService();
  try {
    const result = await new AccountDeletionService(prisma, new PrivateStorageService()).deleteAccount(accountId);
    console.log(result.message);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
