import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';

export interface AccountState {
  deletionRequestedAt: Date | null;
}

@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The account row appears with the first verified request. A deleted account
   * keeps its row as a tombstone, so an older token cannot create it again.
   */
  async findOrCreateAccount(userId: string): Promise<AccountState> {
    const existing = await this.findAccount(userId);
    if (existing) return existing;
    await this.prisma.$executeRaw`
      INSERT INTO users (id) VALUES (${userId}::uuid)
      ON CONFLICT (id) DO NOTHING`;
    const created = await this.findAccount(userId);
    if (!created) throw new Error('Account row missing after insert');
    return created;
  }

  private async findAccount(userId: string): Promise<AccountState | null> {
    const row = await this.prisma.users.findUnique({
      where: { id: userId },
      select: { deletion_requested_at: true },
    });
    return row ? { deletionRequestedAt: row.deletion_requested_at } : null;
  }
}
