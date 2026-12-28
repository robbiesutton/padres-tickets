import { describe, it, expect, vi, beforeEach } from 'vitest';

// Regression test: a released claim must not block re-claiming the same game.
// Claim.gameId is unique and releaseClaim keeps the row with status RELEASED,
// so createClaim must replace a released row instead of rejecting.

const tx = {
  game: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  packageMember: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
  claim: {
    findUnique: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
  },
};

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    game: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => null) },
  },
}));

vi.mock('@/lib/services/activity', () => ({
  logActivity: vi.fn(async () => undefined),
}));

vi.mock('@/lib/services/claim-notifications', () => ({
  sendClaimNotifications: vi.fn(async () => undefined),
}));

import { createClaim } from '@/lib/services/claim';

const game = {
  id: 'game-1',
  packageId: 'pkg-1',
  status: 'AVAILABLE',
  pricePerTicket: 45,
  opponent: 'Colorado Rockies',
  date: new Date('2027-04-06T19:10:00'),
  package: { id: 'pkg-1', userId: 'owner-1' },
};

beforeEach(() => {
  vi.clearAllMocks();
  tx.game.findUnique.mockResolvedValue(game);
  tx.game.update.mockResolvedValue(game);
  tx.packageMember.findUnique.mockResolvedValue(null);
  tx.packageMember.upsert.mockResolvedValue({});
  tx.claim.create.mockImplementation(async ({ data }) => ({
    id: 'claim-new',
    ...data,
  }));
  tx.claim.delete.mockResolvedValue({});
});

describe('createClaim after a release', () => {
  it('replaces a RELEASED claim and succeeds', async () => {
    tx.claim.findUnique.mockResolvedValue({
      id: 'claim-old',
      gameId: 'game-1',
      claimerUserId: 'someone-else',
      status: 'RELEASED',
    });

    const result = await createClaim('game-1', 'claimer-2');

    expect(result.success).toBe(true);
    expect(tx.claim.delete).toHaveBeenCalledWith({
      where: { id: 'claim-old' },
    });
    expect(tx.claim.create).toHaveBeenCalled();
    expect(result.claim?.claimerUserId).toBe('claimer-2');
  });

  it('still rejects when an active claim exists', async () => {
    tx.claim.findUnique.mockResolvedValue({
      id: 'claim-active',
      gameId: 'game-1',
      claimerUserId: 'someone-else',
      status: 'CONFIRMED',
    });

    const result = await createClaim('game-1', 'claimer-2');

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already been claimed/);
    expect(tx.claim.delete).not.toHaveBeenCalled();
    expect(tx.claim.create).not.toHaveBeenCalled();
  });
});
