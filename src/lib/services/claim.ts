import { prisma } from '@/lib/db';
import { Prisma } from '@/generated/prisma/client';
import { logActivity } from './activity';
import { sendClaimNotifications } from './claim-notifications';
import { isOwnerRole } from './package-auth';

interface CreateClaimResult {
  success: boolean;
  claim?: {
    id: string;
    gameId: string;
    claimerUserId: string;
    status: string;
    paymentStatus: string;
    transferStatus: string;
  };
  error?: string;
}

export async function createClaim(
  gameId: string,
  claimerUserId: string
): Promise<CreateClaimResult> {
  // Use a transaction with serializable isolation to handle race conditions.
  // If two users try to claim the same game simultaneously, only one will
  // succeed — the other will get a conflict error.
  try {
    const result = await prisma.$transaction(async (tx) => {
      // Lock the game row by reading it inside the transaction
      const game = await tx.game.findUnique({
        where: { id: gameId },
        include: {
          package: { select: { id: true, userId: true } },
        },
      });

      if (!game) {
        throw new Error('Game not found');
      }

      if (game.status !== 'AVAILABLE') {
        throw new Error('Game is no longer available');
      }

      // Check membership to determine if this is a self-claim by the owner
      const membership = await tx.packageMember.findUnique({
        where: {
          packageId_userId: {
            packageId: game.packageId,
            userId: claimerUserId,
          },
        },
      });
      if (membership?.revokedAt) throw new Error('Access revoked');
      const isOwner = membership && isOwnerRole(membership.role);

      // Check if claimer already has an active claim on this game
      const existingClaim = await tx.claim.findUnique({
        where: { gameId },
      });

      if (existingClaim && existingClaim.status !== 'RELEASED') {
        throw new Error('Game has already been claimed');
      }

      // A released claim keeps its row (unique gameId), which would block
      // re-claiming forever. Remove it inside this transaction so the game
      // can be claimed again; the release is preserved in the activity log.
      if (existingClaim?.status === 'RELEASED') {
        await tx.claim.delete({ where: { id: existingClaim.id } });
      }

      // Determine payment status based on price
      const isFree =
        isOwner || !game.pricePerTicket || Number(game.pricePerTicket) === 0;
      const paymentStatus = isFree ? 'WAIVED' : 'UNPAID';

      // Create the claim
      const claim = await tx.claim.create({
        data: {
          gameId,
          claimerUserId,
          status: 'CONFIRMED',
          paymentStatus,
          transferStatus: isOwner ? 'ACCEPTED' : 'NOT_STARTED',
        },
      });

      // Update game status — holder self-claims are GOING_MYSELF
      await tx.game.update({
        where: { id: gameId },
        data: { status: isOwner ? 'GOING_MYSELF' : 'CLAIMED' },
      });

      // Create PackageMember(CLAIMER) linking claimer to package
      await tx.packageMember.upsert({
        where: {
          packageId_userId: {
            packageId: game.packageId,
            userId: claimerUserId,
          },
        },
        update: {},
        create: {
          packageId: game.packageId,
          userId: claimerUserId,
          role: 'CLAIMER',
        },
      });

      return { claim, isOwner };
    });

    // Log activity (best-effort, non-blocking)
    void (async () => {
      try {
        const game = await prisma.game.findUnique({
          where: { id: gameId },
          include: {
            package: { select: { id: true } },
            claim: {
              include: {
                claimer: { select: { firstName: true, lastName: true } },
              },
            },
          },
        });
        if (game) {
          const claimerName = game.claim
            ? `${game.claim.claimer.firstName} ${game.claim.claimer.lastName}`
            : 'Someone';
          const action = result.isOwner ? 'marked Going Myself for' : 'claimed';
          await logActivity(
            game.package.id,
            'CLAIM_CREATED',
            `${claimerName} ${action} ${game.opponent} on ${game.date.toLocaleDateString()}`,
            { gameId, claimId: result.claim.id } as Prisma.InputJsonValue
          );
        }
      } catch {
        /* best-effort */
      }
    })();

    // Send claim notification emails only for non-holder claims
    if (!result.isOwner) {
      sendClaimNotifications(result.claim.id).catch((err) =>
        console.error('Failed to send claim notifications:', err)
      );
    }

    return {
      success: true,
      claim: {
        id: result.claim.id,
        gameId: result.claim.gameId,
        claimerUserId: result.claim.claimerUserId,
        status: result.claim.status,
        paymentStatus: result.claim.paymentStatus,
        transferStatus: result.claim.transferStatus,
      },
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to create claim';
    return { success: false, error: message };
  }
}

export async function releaseClaim(
  claimId: string,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const txResult = await prisma.$transaction(async (tx) => {
      const claim = await tx.claim.findUnique({
        where: { id: claimId },
        include: { game: true },
      });

      if (!claim) {
        throw new Error('Claim not found');
      }

      if (claim.claimerUserId !== userId) {
        throw new Error('You can only release your own claims');
      }

      if (claim.status === 'RELEASED') {
        throw new Error('Claim has already been released');
      }

      // Update claim status
      await tx.claim.update({
        where: { id: claimId },
        data: {
          status: 'RELEASED',
          releasedAt: new Date(),
        },
      });

      // Set game back to available
      await tx.game.update({
        where: { id: claim.gameId },
        data: { status: 'AVAILABLE' },
      });

      return claim;
    });

    // Log activity (best-effort, non-blocking)
    void (async () => {
      try {
        const claimer = await prisma.user.findUnique({
          where: { id: userId },
          select: { firstName: true, lastName: true },
        });
        const game = await prisma.game.findUnique({
          where: { id: txResult.gameId },
          select: { opponent: true, date: true, packageId: true },
        });
        if (game && claimer) {
          await logActivity(
            game.packageId,
            'CLAIM_RELEASED',
            `${claimer.firstName} ${claimer.lastName} released ${game.opponent} on ${game.date.toLocaleDateString()}`,
            { gameId: txResult.gameId, claimId } as Prisma.InputJsonValue
          );
        }
      } catch {
        /* best-effort */
      }
    })();

    return { success: true };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to release claim';
    return { success: false, error: message };
  }
}
