import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';

export interface ActiveConsent {
  function: string;
  provider: string;
  grantedAt: Date;
}

@Injectable()
export class ConsentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findActive(userId: string): Promise<ActiveConsent[]> {
    const rows = await this.prisma.ai_consents.findMany({
      where: { user_id: userId, revoked_at: null },
      select: { function: true, provider: true, granted_at: true },
    });
    return rows.map((row) => ({
      function: row.function,
      provider: row.provider,
      grantedAt: row.granted_at,
    }));
  }

  /** Granting again keeps the first instant; granting after a withdrawal resets it. */
  async grant(userId: string, fn: string, provider: string): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO ai_consents (user_id, function, provider)
      VALUES (${userId}::uuid, ${fn}, ${provider})
      ON CONFLICT (user_id, function, provider) DO UPDATE
      SET granted_at = CASE
            WHEN ai_consents.revoked_at IS NULL THEN ai_consents.granted_at
            ELSE now()
          END,
          revoked_at = NULL`;
  }

  /** Withdraws the permission for the function, whichever provider it named. */
  async revoke(userId: string, fn: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE ai_consents SET revoked_at = now()
      WHERE user_id = ${userId}::uuid AND function = ${fn}
        AND revoked_at IS NULL`;
  }
}
