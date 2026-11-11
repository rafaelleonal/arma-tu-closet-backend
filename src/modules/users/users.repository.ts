import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';

export interface UserRecord {
  id: string;
  createdAt: Date;
}

@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(userId: string): Promise<UserRecord | null> {
    const row = await this.prisma.users.findUnique({
      where: { id: userId },
      select: { id: true, created_at: true },
    });
    return row ? { id: row.id, createdAt: row.created_at } : null;
  }

  /** The first request wins; repeating it keeps the original instant. */
  async markDeletionRequested(userId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE users SET deletion_requested_at = now()
      WHERE id = ${userId}::uuid AND deletion_requested_at IS NULL`;
  }

  async markIdentityDeleted(userId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE users SET identity_deleted_at = now()
      WHERE id = ${userId}::uuid
        AND deletion_requested_at IS NOT NULL
        AND identity_deleted_at IS NULL`;
  }

  /**
   * Real deletion of everything the person owns in other tables. The
   * database refuses it for an account that has not asked to be deleted.
   */
  async erasePersonalData(userId: string): Promise<void> {
    // The function returns void, which the driver cannot read back as is.
    await this.prisma
      .$queryRaw`SELECT erase_user_data(${userId}::uuid)::text AS erased`;
  }

  async findPendingDeletionIds(limit: number): Promise<string[]> {
    const rows = await this.prisma.users.findMany({
      where: {
        deletion_requested_at: { not: null },
        identity_deleted_at: null,
      },
      orderBy: { deletion_requested_at: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** The runtime role cannot DELETE; the database function owns the removal. */
  async purgeDeletedAccounts(tombstoneHours: number): Promise<number> {
    const [result] = await this.prisma.$queryRaw<{ purged: number }[]>`
      SELECT purge_deleted_users(make_interval(hours => ${tombstoneHours}::int)) AS purged`;
    return result.purged;
  }
}
