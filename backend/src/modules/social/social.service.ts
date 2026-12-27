import { redis } from '../../config/redis';
import { AppError } from '../../middleware/errorHandler';
import { emitToUser } from '../../ws/socket';
import { authRepository, UserRow } from '../auth/auth.repository';
import { catalogRepository } from '../catalog/catalog.repository';
import { toAlbumDto } from '../catalog/catalog.service';
import { NotificationRow, ReviewRow, socialRepository } from './social.repository';

const UNREAD_NOTIF_PREFIX = 'notification:unread-count:';

function toUserSummary(user: Pick<UserRow, 'id' | 'username' | 'is_private'>) {
  return {
    id: user.id,
    username: user.username,
    isPrivate: user.is_private,
  };
}

async function requireCurrentUser(username: string | undefined): Promise<UserRow> {
  if (!username?.trim()) throw new AppError(401, 'Not authenticated');
  const user = await authRepository.findByUsername(username);
  if (!user) throw new AppError(401, 'User not found or unauthenticated');
  return user;
}

async function resolveUserByIdOrFallback(userId: number) {
  const user = await authRepository.findById(userId);
  if (user) return toUserSummary(user);
  return { id: userId, username: `user_${userId}`, isPrivate: false };
}

function buildNotificationMessage(type: string, actorUsername: string): string {
  switch (type) {
    case 'FOLLOW':
      return `${actorUsername} started following you`;
    case 'FOLLOW_REQUEST':
      return `${actorUsername} sent you a follow request`;
    case 'FOLLOW_ACCEPT':
      return `${actorUsername} accepted your follow request`;
    case 'LIKE':
      return `${actorUsername} liked your review`;
    case 'COMMENT':
      return `${actorUsername} commented on your review`;
    case 'DM':
      return `${actorUsername} sent you a message`;
    default:
      return 'You have a new notification';
  }
}

async function createAndPushNotification(params: {
  recipientId: number;
  recipientUsername?: string | null;
  actorUsername: string;
  type: string;
  data: string | null;
}): Promise<NotificationRow> {
  const message = buildNotificationMessage(params.type, params.actorUsername);
  const notification = await socialRepository.createNotification({
    userId: params.recipientId,
    type: params.type,
    message,
    data: params.data,
  });

  if (redis) {
    await redis.incr(`${UNREAD_NOTIF_PREFIX}${params.recipientId}`).catch(() => {});
  }

  let targetUsername = params.recipientUsername ?? null;
  if (!targetUsername) {
    const user = await authRepository.findById(params.recipientId).catch(() => null);
    targetUsername = user?.username ?? null;
  }

  emitToUser(targetUsername, 'notification:new', {
    id: notification.id,
    type: notification.type,
    message: notification.message,
    data: notification.data,
    read: notification.read,
    createdAt: notification.created_at.toISOString(),
  });

  return notification;
}

async function toReviewResponse(review: ReviewRow) {
  const [user, album] = await Promise.all([
    authRepository.findById(review.user_id).catch(() => null),
    catalogRepository.findAlbumById(review.album_id).catch(() => null),
  ]);

  return {
    id: review.id,
    user: { id: review.user_id, username: user?.username ?? null },
    album: album
      ? toAlbumDto(album)
      : { id: review.album_id, title: null, musicBrainzId: null, coverArtUrl: null, artist: null },
    rating: review.rating,
    content: review.content,
    createdAt: review.created_at,
    likesCount: 0,
    liked: false,
  };
}

export const socialService = {
  // ──────────────── Reviews ────────────────

  async saveReview(
    username: string | undefined,
    albumId: number,
    rating: number | null | undefined,
    content: string | null | undefined
  ) {
    const user = await requireCurrentUser(username);
    const album = await catalogRepository.findAlbumById(albumId);
    if (!album) throw new AppError(404, 'Album not found');

    const row = await socialRepository.upsertReview({
      userId: user.id,
      albumId,
      rating,
      content: content ?? null,
      updateContent: true,
    });
    return toReviewResponse(row);
  },

  async saveRating(username: string | undefined, albumId: number, rating: number) {
    const user = await requireCurrentUser(username);
    const album = await catalogRepository.findAlbumById(albumId);
    if (!album) throw new AppError(404, 'Album not found');

    const row = await socialRepository.upsertReview({
      userId: user.id,
      albumId,
      rating,
      content: null,
      updateContent: false,
    });
    return toReviewResponse(row);
  },

  async removeRating(username: string | undefined, albumId: number) {
    const user = await requireCurrentUser(username);
    const review = await socialRepository.findReviewByUserAndAlbum(user.id, albumId);
    if (!review) return;

    if (!review.content || !review.content.trim()) {
      await socialRepository.deleteReviewCascade(review.id);
    } else {
      await socialRepository.clearReviewRating(review.id);
    }
  },

  async getAlbumReviews(albumId: number) {
    const rows = await socialRepository.findReviewsByAlbumId(albumId);
    return Promise.all(rows.map(toReviewResponse));
  },

  async getUserReviews(userId: number) {
    const rows = await socialRepository.findReviewsByUserId(userId);
    return Promise.all(rows.map(toReviewResponse));
  },

  async deleteReview(username: string | undefined, reviewId: number) {
    const user = await requireCurrentUser(username);
    const review = await socialRepository.findReviewById(reviewId);
    if (!review) throw new AppError(404, 'Review not found');
    if (review.user_id !== user.id) {
      throw new AppError(403, "Cannot delete another user's review");
    }
    await socialRepository.deleteReviewCascade(reviewId);
  },

  async isReviewLiked(username: string | undefined, reviewId: number) {
    if (!username?.trim()) return false;
    const user = await authRepository.findByUsername(username);
    if (!user) return false;
    return socialRepository.hasReviewLike(user.id, reviewId);
  },

  async likeReview(username: string | undefined, reviewId: number) {
    const user = await requireCurrentUser(username);
    const review = await socialRepository.findReviewById(reviewId);
    if (!review) throw new AppError(404, 'Review not found');

    const inserted = await socialRepository.createReviewLikeIfAbsent(user.id, reviewId);
    if (inserted && review.user_id !== user.id) {
      await createAndPushNotification({
        recipientId: review.user_id,
        actorUsername: user.username,
        type: 'LIKE',
        data: null,
      }).catch(() => {});
      await socialRepository
        .createActivity({
          userId: review.user_id,
          actorId: user.id,
          actorUsername: user.username,
          type: 'LIKE',
          data: null,
        })
        .catch(() => {});
    }
  },

  async unlikeReview(username: string | undefined, reviewId: number) {
    const user = await requireCurrentUser(username);
    await socialRepository.deleteReviewLike(user.id, reviewId);
  },

  async getReviewLikeCount(reviewId: number) {
    const review = await socialRepository.findReviewById(reviewId);
    if (!review) throw new AppError(404, 'Review not found');
    return socialRepository.countReviewLikes(reviewId);
  },

  async addReviewComment(username: string | undefined, reviewId: number, content: string) {
    const user = await requireCurrentUser(username);
    const review = await socialRepository.findReviewById(reviewId);
    if (!review) throw new AppError(404, 'Review not found');

    const comment = await socialRepository.createReviewComment(user.id, reviewId, content);
    if (review.user_id !== user.id) {
      await createAndPushNotification({
        recipientId: review.user_id,
        actorUsername: user.username,
        type: 'COMMENT',
        data: null,
      }).catch(() => {});
      await socialRepository
        .createActivity({
          userId: review.user_id,
          actorId: user.id,
          actorUsername: user.username,
          type: 'COMMENT',
          data: null,
        })
        .catch(() => {});
    }

    return {
      id: comment.id,
      user: { id: user.id, username: user.username },
      content: comment.content,
      createdAt: comment.created_at,
    };
  },

  async getReviewComments(reviewId: number) {
    const review = await socialRepository.findReviewById(reviewId);
    if (!review) throw new AppError(404, 'Review not found');
    const comments = await socialRepository.findCommentsByReviewId(reviewId);
    return Promise.all(
      comments.map(async (c) => {
        const u = await authRepository.findById(c.user_id).catch(() => null);
        return {
          id: c.id,
          user: { id: c.user_id, username: u?.username ?? null },
          content: c.content,
          createdAt: c.created_at,
        };
      })
    );
  },

  // ──────────────── Lists / Collections ────────────────

  async createList(
    username: string | undefined,
    body: { title: string; description?: string | null; isPublic: boolean }
  ) {
    const user = await requireCurrentUser(username);
    const list = await socialRepository.createList(
      user.id,
      body.title,
      body.description ?? null,
      body.isPublic
    );
    return {
      id: list.id,
      title: list.title,
      description: list.description,
      isPublic: list.is_public,
      public: list.is_public,
      createdAt: list.created_at,
      owner: { id: user.id, username: user.username },
    };
  },

  async getPublicLists() {
    const lists = await socialRepository.findPublicLists();
    return Promise.all(
      lists.map(async (list) => {
        const owner = await authRepository.findById(list.owner_id).catch(() => null);
        return {
          id: list.id,
          title: list.title,
          description: list.description,
          isPublic: list.is_public,
          public: list.is_public,
          createdAt: list.created_at,
          owner: { id: list.owner_id, username: owner?.username ?? null },
        };
      })
    );
  },

  async getListById(listId: number, viewerUsername: string | undefined) {
    const list = await socialRepository.findListById(listId);
    if (!list) throw new AppError(404, 'List not found');

    if (!list.is_public) {
      const viewer = viewerUsername ? await authRepository.findByUsername(viewerUsername) : null;
      if (!viewer || viewer.id !== list.owner_id) {
        throw new AppError(403, 'This collection is private');
      }
    }

    const owner = await authRepository.findById(list.owner_id).catch(() => null);
    return {
      id: list.id,
      title: list.title,
      description: list.description,
      isPublic: list.is_public,
      public: list.is_public,
      createdAt: list.created_at,
      owner: { id: list.owner_id, username: owner?.username ?? null },
    };
  },

  async getMyLists(username: string | undefined) {
    const user = await requireCurrentUser(username);
    const lists = await socialRepository.findListsByOwner(user.id, false);
    return lists.map((list) => ({
      id: list.id,
      title: list.title,
      description: list.description,
      isPublic: list.is_public,
      public: list.is_public,
      createdAt: list.created_at,
      owner: { id: user.id, username: user.username },
    }));
  },

  async getUserLists(targetUsername: string, viewerUsername: string | undefined) {
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!target) throw new AppError(404, 'User not found');

    const isSelf = Boolean(
      viewerUsername && target.username.toLowerCase() === viewerUsername.toLowerCase()
    );
    const lists = await socialRepository.findListsByOwner(target.id, !isSelf);
    return lists.map((list) => ({
      id: list.id,
      title: list.title,
      description: list.description,
      isPublic: list.is_public,
      public: list.is_public,
      createdAt: list.created_at,
      owner: { id: target.id, username: target.username },
    }));
  },

  async getListAlbums(listId: number, viewerUsername: string | undefined) {
    const list = await socialRepository.findListById(listId);
    if (!list) throw new AppError(404, 'List not found');

    if (!list.is_public) {
      const viewer = viewerUsername ? await authRepository.findByUsername(viewerUsername) : null;
      if (!viewer || viewer.id !== list.owner_id) {
        throw new AppError(403, 'This collection is private');
      }
    }

    const items = await socialRepository.findListItems(listId);
    return Promise.all(
      items.map(async (item) => {
        const album = await catalogRepository.findAlbumById(item.album_id).catch(() => null);
        return {
          id: item.id,
          album: album
            ? toAlbumDto(album)
            : { id: item.album_id, title: null, musicBrainzId: null, coverArtUrl: null, artist: null },
          position: item.position,
        };
      })
    );
  },

  async addAlbumToList(username: string | undefined, listId: number, albumId: number) {
    const user = await requireCurrentUser(username);
    const list = await socialRepository.findListById(listId);
    if (!list) throw new AppError(404, 'List not found');
    if (list.owner_id !== user.id) {
      throw new AppError(403, 'Only the creator can add records to this collection');
    }

    const album = await catalogRepository.findAlbumById(albumId).catch(() => null);
    const item = await socialRepository.addAlbumToList(listId, albumId);
    return {
      id: item.id,
      album: album
        ? toAlbumDto(album)
        : { id: albumId, title: null, musicBrainzId: null, coverArtUrl: null, artist: null },
      position: item.position,
    };
  },

  async removeAlbumFromList(username: string | undefined, listId: number, albumId: number) {
    const user = await requireCurrentUser(username);
    const list = await socialRepository.findListById(listId);
    if (!list) throw new AppError(404, 'List not found');
    if (list.owner_id !== user.id) {
      throw new AppError(403, 'Only the creator can edit this collection');
    }
    await socialRepository.removeAlbumFromList(listId, albumId);
  },

  async updateList(
    username: string | undefined,
    listId: number,
    body: { title: string; description?: string | null; isPublic: boolean }
  ) {
    const user = await requireCurrentUser(username);
    const list = await socialRepository.findListById(listId);
    if (!list) throw new AppError(404, 'Collection not found');
    if (list.owner_id !== user.id) {
      throw new AppError(403, 'Only the creator can edit this collection');
    }

    const updated = await socialRepository.updateList(
      listId,
      body.title,
      body.description ?? null,
      body.isPublic
    );
    return {
      id: updated.id,
      title: updated.title,
      description: updated.description,
      isPublic: updated.is_public,
      public: updated.is_public,
      createdAt: updated.created_at,
      owner: { id: user.id, username: user.username },
    };
  },

  async deleteList(username: string | undefined, listId: number) {
    const user = await requireCurrentUser(username);
    const list = await socialRepository.findListById(listId);
    if (!list) throw new AppError(404, 'Collection not found');
    if (list.owner_id !== user.id) {
      throw new AppError(403, 'Only the creator can delete this collection');
    }
    await socialRepository.deleteListCascade(listId);
  },

  // ──────────────── Follows & Privacy ────────────────

  async followUser(followerUsername: string | undefined, targetUsername: string) {
    const follower = await requireCurrentUser(followerUsername);
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!target) throw new AppError(404, 'User not found');
    if (follower.id === target.id) {
      throw new AppError(400, 'You cannot follow yourself');
    }

    const initialStatus = target.is_private ? 'PENDING' : 'ACCEPTED';
    const { row } = await socialRepository.createFollowIfAbsent(follower.id, target.id, initialStatus);

    if (target.is_private && row.status === 'PENDING') {
      await createAndPushNotification({
        recipientId: target.id,
        recipientUsername: target.username,
        actorUsername: follower.username,
        type: 'FOLLOW_REQUEST',
        data: 'sent you a follow request',
      }).catch(() => {});
    } else if (row.status === 'ACCEPTED') {
      await createAndPushNotification({
        recipientId: target.id,
        recipientUsername: target.username,
        actorUsername: follower.username,
        type: 'FOLLOW',
        data: null,
      }).catch(() => {});
      await socialRepository
        .createActivity({
          userId: target.id,
          actorId: follower.id,
          actorUsername: follower.username,
          type: 'FOLLOW',
          data: null,
        })
        .catch(() => {});
    }

    return {
      id: row.id,
      follower: toUserSummary(follower),
      following: toUserSummary(target),
      status: row.status,
      createdAt: row.created_at,
    };
  },

  async unfollowUser(followerUsername: string | undefined, targetUsername: string) {
    const follower = await requireCurrentUser(followerUsername);
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!target) throw new AppError(404, 'User not found');
    await socialRepository.deleteFollowPair(follower.id, target.id);
  },

  async getFollowers(targetUsername: string, viewerUsername: string | undefined) {
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!target) throw new AppError(404, 'User not found');

    if (target.is_private) {
      const viewer = viewerUsername ? await authRepository.findByUsername(viewerUsername) : null;
      const isSelf = Boolean(viewer && viewer.id === target.id);
      const acceptedFollow = viewer
        ? await socialRepository.findFollow(viewer.id, target.id)
        : null;
      if (!isSelf && acceptedFollow?.status !== 'ACCEPTED') {
        throw new AppError(403, 'This account is private');
      }
    }

    const rows = await socialRepository.findFollowers(target.id, 'ACCEPTED');
    const targetSummary = toUserSummary(target);
    return Promise.all(
      rows.map(async (f) => ({
        id: f.id,
        follower: await resolveUserByIdOrFallback(f.follower_id),
        following: targetSummary,
        status: f.status,
        createdAt: f.created_at,
      }))
    );
  },

  async getFollowing(targetUsername: string, viewerUsername: string | undefined) {
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!target) throw new AppError(404, 'User not found');

    if (target.is_private) {
      const viewer = viewerUsername ? await authRepository.findByUsername(viewerUsername) : null;
      const isSelf = Boolean(viewer && viewer.id === target.id);
      const acceptedFollow = viewer
        ? await socialRepository.findFollow(viewer.id, target.id)
        : null;
      if (!isSelf && acceptedFollow?.status !== 'ACCEPTED') {
        throw new AppError(403, 'This account is private');
      }
    }

    const rows = await socialRepository.findFollowing(target.id, 'ACCEPTED');
    const targetSummary = toUserSummary(target);
    return Promise.all(
      rows.map(async (f) => ({
        id: f.id,
        follower: targetSummary,
        following: await resolveUserByIdOrFallback(f.following_id),
        status: f.status,
        createdAt: f.created_at,
      }))
    );
  },

  async isFollowing(viewerUsername: string | undefined, targetUsername: string) {
    if (!viewerUsername?.trim()) return false;
    const viewer = await authRepository.findByUsername(viewerUsername);
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!viewer || !target) return false;
    const follow = await socialRepository.findFollow(viewer.id, target.id);
    return follow?.status === 'ACCEPTED';
  },

  async getFollowStatus(viewerUsername: string | undefined, targetUsername: string) {
    if (!viewerUsername?.trim()) return { status: 'NONE', following: false, pending: false };
    const viewer = await authRepository.findByUsername(viewerUsername);
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!viewer || !target) return { status: 'NONE', following: false, pending: false };

    const follow = await socialRepository.findFollow(viewer.id, target.id);
    if (!follow) return { status: 'NONE', following: false, pending: false };
    if (follow.status === 'ACCEPTED') return { status: 'FOLLOWING', following: true, pending: false };
    if (follow.status === 'PENDING') return { status: 'PENDING', following: false, pending: true };
    return { status: 'NONE', following: false, pending: false };
  },

  async getPendingFollowRequests(username: string | undefined) {
    const current = await requireCurrentUser(username);
    const rows = await socialRepository.findFollowers(current.id, 'PENDING');
    const currentSummary = toUserSummary(current);
    return Promise.all(
      rows.map(async (f) => ({
        id: f.id,
        follower: await resolveUserByIdOrFallback(f.follower_id),
        following: currentSummary,
        status: f.status,
        createdAt: f.created_at,
      }))
    );
  },

  async acceptFollowRequest(username: string | undefined, requestId: number) {
    const current = await requireCurrentUser(username);
    const follow = await socialRepository.findFollowById(requestId);
    if (!follow) throw new AppError(404, 'Follow request not found');
    if (follow.following_id !== current.id) {
      throw new AppError(403, 'Not authorized to accept this request');
    }

    await socialRepository.updateFollowStatus(follow.id, 'ACCEPTED');
    const follower = await resolveUserByIdOrFallback(follow.follower_id);

    await createAndPushNotification({
      recipientId: follow.follower_id,
      recipientUsername: follower.username,
      actorUsername: current.username,
      type: 'FOLLOW_ACCEPT',
      data: 'accepted your follow request',
    }).catch(() => {});
    await socialRepository
      .createActivity({
        userId: current.id,
        actorId: follow.follower_id,
        actorUsername: follower.username,
        type: 'FOLLOW',
        data: null,
      })
      .catch(() => {});

    return {
      id: follow.id,
      follower,
      following: toUserSummary(current),
      status: 'ACCEPTED',
      createdAt: follow.created_at,
    };
  },

  async declineFollowRequest(username: string | undefined, requestId: number) {
    const current = await requireCurrentUser(username);
    const follow = await socialRepository.findFollowById(requestId);
    if (!follow) throw new AppError(404, 'Follow request not found');
    if (follow.following_id !== current.id) {
      throw new AppError(403, 'Not authorized to decline this request');
    }
    await socialRepository.deleteFollowById(follow.id);
  },

  // ──────────────── Feed & Notifications ────────────────

  async getActivityFeed(username: string | undefined, page: number, size: number) {
    const user = await requireCurrentUser(username);
    const rows = await socialRepository.findActivities(user.id, page, size);
    return rows.map((a) => ({
      id: a.id,
      type: a.type,
      actorUsername: a.actor_username,
      data: a.data,
      createdAt: a.created_at,
    }));
  },

  async getNotifications(username: string | undefined) {
    const user = await requireCurrentUser(username);
    const rows = await socialRepository.findNotifications(user.id);
    return rows.map((n) => ({
      id: n.id,
      type: n.type,
      message: n.message,
      data: n.data,
      read: n.read,
      createdAt: n.created_at,
    }));
  },

  async getUnreadNotificationsCount(username: string | undefined) {
    const user = await requireCurrentUser(username);
    if (redis) {
      const val = await redis.get(`${UNREAD_NOTIF_PREFIX}${user.id}`).catch(() => null);
      if (val !== null && !Number.isNaN(Number(val))) return Number(val);
    }
    return socialRepository.countUnreadNotifications(user.id);
  },

  async markNotificationRead(username: string | undefined, id: number) {
    const user = await requireCurrentUser(username);
    const notif = await socialRepository.findNotificationById(id);
    if (!notif) throw new AppError(404, 'Notification not found');
    if (notif.user_id !== user.id) throw new AppError(403, 'Not your notification');

    await socialRepository.markNotificationRead(id);
    if (redis) {
      await redis.del(`${UNREAD_NOTIF_PREFIX}${user.id}`).catch(() => {});
    }
  },

  // ──────────────── Direct Messages ────────────────

  async getConversations(username: string | undefined) {
    const current = await requireCurrentUser(username);
    const all = await socialRepository.findAllMessagesForUser(current.id);

    const summaries: Array<{
      userId: number;
      username: string;
      lastMessage: string;
      lastSentAt: Date;
      fromMe: boolean;
      unreadCount: number;
    }> = [];
    const seenPartners = new Set<number>();

    for (const msg of all) {
      const sentByCurrent = msg.sender_id === current.id;
      const partnerId = sentByCurrent ? msg.recipient_id : msg.sender_id;
      if (!seenPartners.add(partnerId)) continue;

      const partner =
        partnerId === current.id
          ? { id: current.id, username: current.username }
          : await resolveUserByIdOrFallback(partnerId);
      const unreadCount = await socialRepository.countUnreadMessagesFromSender(
        current.id,
        partnerId
      );

      summaries.push({
        userId: partner.id,
        username: partner.username,
        lastMessage: msg.content,
        lastSentAt: msg.sent_at,
        fromMe: sentByCurrent,
        unreadCount,
      });
    }

    return summaries;
  },

  async checkRecipient(username: string | undefined, targetUsername: string) {
    const current = await requireCurrentUser(username);
    const target = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!target) {
      return {
        userExists: false,
        username: targetUsername,
        userId: null,
        canMessage: false,
        followStatus: 'NONE',
        isFollowedBy: false,
        reason: `Account @${targetUsername} does not exist.`,
      };
    }

    if (target.id === current.id) {
      return {
        userExists: true,
        username: target.username,
        userId: target.id,
        canMessage: false,
        followStatus: 'SELF',
        isFollowedBy: false,
        reason: 'You cannot direct message yourself.',
      };
    }

    const follow = await socialRepository.findFollow(current.id, target.id);
    const followStatus = follow?.status ?? 'NONE';
    const reverseFollow = await socialRepository.findFollow(target.id, current.id);
    const isFollowedBy = reverseFollow?.status === 'ACCEPTED';
    const canMessage = followStatus.toUpperCase() === 'ACCEPTED' || isFollowedBy;

    let reason: string | null = null;
    if (!canMessage) {
      reason =
        followStatus.toUpperCase() === 'PENDING'
          ? `Your follow request to @${target.username} is pending approval.`
          : `You must follow @${target.username} and have your follow request approved before sending direct messages.`;
    }

    return {
      userExists: true,
      username: target.username,
      userId: target.id,
      canMessage,
      followStatus,
      isFollowedBy,
      reason,
    };
  },

  async sendMessage(username: string | undefined, targetUsername: string, content: string) {
    const sender = await requireCurrentUser(username);
    const recipient = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!recipient) throw new AppError(404, `Account @${targetUsername} does not exist.`);
    if (sender.id === recipient.id) {
      throw new AppError(400, 'You cannot send direct messages to yourself');
    }

    const f1 = await socialRepository.findFollow(sender.id, recipient.id);
    const f2 = await socialRepository.findFollow(recipient.id, sender.id);
    const allowed = f1?.status === 'ACCEPTED' || f2?.status === 'ACCEPTED';
    if (!allowed) {
      if (f1?.status === 'PENDING') {
        throw new AppError(403, `Your follow request to @${targetUsername} is pending approval.`);
      }
      throw new AppError(
        403,
        `You must follow @${targetUsername} and have your request approved to send direct messages.`
      );
    }

    const msg = await socialRepository.createDirectMessage(sender.id, recipient.id, content);

    await createAndPushNotification({
      recipientId: recipient.id,
      recipientUsername: recipient.username,
      actorUsername: sender.username,
      type: 'DM',
      data: content,
    }).catch(() => {});

    await socialRepository
      .createActivity({
        userId: recipient.id,
        actorId: sender.id,
        actorUsername: sender.username,
        type: 'MESSAGE',
        data: content,
      })
      .catch(() => {});

    emitToUser(recipient.username, 'dm:new', {
      id: msg.id,
      senderUsername: sender.username,
      content: msg.content,
      sentAt: msg.sent_at.toISOString(),
      isRead: msg.is_read,
      readAt: msg.read_at,
    });

    return {
      id: msg.id,
      sender: { id: sender.id, username: sender.username },
      recipient: { id: recipient.id, username: recipient.username },
      content: msg.content,
      sentAt: msg.sent_at,
      isRead: msg.is_read,
      readAt: msg.read_at,
    };
  },

  async getConversation(username: string | undefined, targetUsername: string) {
    const current = await requireCurrentUser(username);
    const other = await authRepository.findByUsernameIgnoreCase(targetUsername);
    if (!other) throw new AppError(404, `Account @${targetUsername} does not exist.`);

    const msgs = await socialRepository.findConversationMessages(current.id, other.id);
    const currentSummary = { id: current.id, username: current.username };
    const otherSummary = { id: other.id, username: other.username };

    return msgs.map((m) => ({
      id: m.id,
      sender: m.sender_id === current.id ? currentSummary : otherSummary,
      recipient: m.recipient_id === current.id ? currentSummary : otherSummary,
      content: m.content,
      sentAt: m.sent_at,
      isRead: m.is_read,
      readAt: m.read_at,
    }));
  },

  async markConversationAsRead(username: string | undefined, partnerUsername: string) {
    const current = await requireCurrentUser(username);
    const partner = await authRepository.findByUsernameIgnoreCase(partnerUsername);
    if (!partner) throw new AppError(404, `Account @${partnerUsername} does not exist.`);

    const updated = await socialRepository.markConversationAsRead(current.id, partner.id);
    if (updated > 0) {
      emitToUser(partner.username, 'dm:read', {
        readerUsername: current.username,
        readAt: new Date().toISOString(),
      });
    }
  },

  async getUnreadMessageCount(username: string | undefined) {
    const current = await requireCurrentUser(username);
    const unreadCount = await socialRepository.countUnreadMessagesTotal(current.id);
    return { unreadCount };
  },
};
