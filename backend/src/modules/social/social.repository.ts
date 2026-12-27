import { socialPool } from '../../config/db';

export interface ReviewRow {
  id: number;
  user_id: number;
  album_id: number;
  rating: number | null;
  content: string | null;
  created_at: Date;
}

export interface ReviewCommentRow {
  id: number;
  user_id: number;
  review_id: number;
  content: string;
  created_at: Date;
}

export interface MusicListRow {
  id: number;
  owner_id: number;
  title: string;
  description: string | null;
  is_public: boolean;
  created_at: Date;
}

export interface MusicListItemRow {
  id: number;
  list_id: number;
  album_id: number;
  position: number;
}

export interface FollowRow {
  id: number;
  follower_id: number;
  following_id: number;
  status: string;
  created_at: Date;
}

export interface ActivityRow {
  id: number;
  user_id: number;
  actor_id: number;
  actor_username: string | null;
  type: string | null;
  data: string | null;
  created_at: Date;
}

export interface NotificationRow {
  id: number;
  user_id: number;
  type: string | null;
  message: string | null;
  data: string | null;
  read: boolean;
  created_at: Date;
}

export interface DirectMessageRow {
  id: number;
  sender_id: number;
  recipient_id: number;
  content: string;
  sent_at: Date;
  is_read: boolean;
  read_at: Date | null;
}

export const socialRepository = {
  // ──────────────── Reviews ────────────────

  async findReviewById(id: number): Promise<ReviewRow | null> {
    const { rows } = await socialPool.query<ReviewRow>(
      'SELECT id, user_id, album_id, rating, content, created_at FROM review WHERE id = $1 LIMIT 1',
      [id]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id), user_id: Number(rows[0].user_id), album_id: Number(rows[0].album_id) } : null;
  },

  async findReviewByUserAndAlbum(userId: number, albumId: number): Promise<ReviewRow | null> {
    const { rows } = await socialPool.query<ReviewRow>(
      'SELECT id, user_id, album_id, rating, content, created_at FROM review WHERE user_id = $1 AND album_id = $2 LIMIT 1',
      [userId, albumId]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id), user_id: Number(rows[0].user_id), album_id: Number(rows[0].album_id) } : null;
  },

  async upsertReview(params: {
    userId: number;
    albumId: number;
    rating: number | null | undefined;
    content: string | null | undefined;
    updateContent: boolean;
  }): Promise<ReviewRow> {
    const existing = await this.findReviewByUserAndAlbum(params.userId, params.albumId);
    if (!existing) {
      const { rows } = await socialPool.query<ReviewRow>(
        `INSERT INTO review (user_id, album_id, rating, content, created_at)
         VALUES ($1, $2, $3, $4, NOW())
         RETURNING id, user_id, album_id, rating, content, created_at`,
        [params.userId, params.albumId, params.rating ?? null, params.content ?? null]
      );
      return { ...rows[0], id: Number(rows[0].id), user_id: Number(rows[0].user_id), album_id: Number(rows[0].album_id) };
    }

    const nextRating = params.rating !== undefined ? params.rating : existing.rating;
    const nextContent = params.updateContent ? (params.content ?? null) : existing.content;
    const { rows } = await socialPool.query<ReviewRow>(
      `UPDATE review SET rating = $1, content = $2 WHERE id = $3
       RETURNING id, user_id, album_id, rating, content, created_at`,
      [nextRating, nextContent, existing.id]
    );
    return { ...rows[0], id: Number(rows[0].id), user_id: Number(rows[0].user_id), album_id: Number(rows[0].album_id) };
  },

  async clearReviewRating(reviewId: number): Promise<void> {
    await socialPool.query('UPDATE review SET rating = NULL WHERE id = $1', [reviewId]);
  },

  async deleteReviewCascade(reviewId: number): Promise<void> {
    const client = await socialPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM review_comment WHERE review_id = $1', [reviewId]);
      await client.query('DELETE FROM review_like WHERE review_id = $1', [reviewId]);
      await client.query('DELETE FROM review WHERE id = $1', [reviewId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async findReviewsByAlbumId(albumId: number): Promise<ReviewRow[]> {
    const { rows } = await socialPool.query<ReviewRow>(
      'SELECT id, user_id, album_id, rating, content, created_at FROM review WHERE album_id = $1 ORDER BY created_at DESC',
      [albumId]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id), album_id: Number(r.album_id) }));
  },

  async findReviewsByUserId(userId: number): Promise<ReviewRow[]> {
    const { rows } = await socialPool.query<ReviewRow>(
      'SELECT id, user_id, album_id, rating, content, created_at FROM review WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id), album_id: Number(r.album_id) }));
  },

  async hasReviewLike(userId: number, reviewId: number): Promise<boolean> {
    const { rowCount } = await socialPool.query(
      'SELECT 1 FROM review_like WHERE user_id = $1 AND review_id = $2 LIMIT 1',
      [userId, reviewId]
    );
    return (rowCount ?? 0) > 0;
  },

  async createReviewLikeIfAbsent(userId: number, reviewId: number): Promise<boolean> {
    const { rowCount } = await socialPool.query(
      `INSERT INTO review_like (user_id, review_id, created_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (user_id, review_id) DO NOTHING`,
      [userId, reviewId]
    );
    return (rowCount ?? 0) > 0;
  },

  async deleteReviewLike(userId: number, reviewId: number): Promise<void> {
    await socialPool.query('DELETE FROM review_like WHERE user_id = $1 AND review_id = $2', [
      userId,
      reviewId,
    ]);
  },

  async countReviewLikes(reviewId: number): Promise<number> {
    const { rows } = await socialPool.query<{ cnt: string }>(
      'SELECT COUNT(*) AS cnt FROM review_like WHERE review_id = $1',
      [reviewId]
    );
    return Number(rows[0]?.cnt ?? 0);
  },

  async createReviewComment(userId: number, reviewId: number, content: string): Promise<ReviewCommentRow> {
    const { rows } = await socialPool.query<ReviewCommentRow>(
      `INSERT INTO review_comment (user_id, review_id, content, created_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING id, user_id, review_id, content, created_at`,
      [userId, reviewId, content]
    );
    return { ...rows[0], id: Number(rows[0].id), user_id: Number(rows[0].user_id), review_id: Number(rows[0].review_id) };
  },

  async findCommentsByReviewId(reviewId: number): Promise<ReviewCommentRow[]> {
    const { rows } = await socialPool.query<ReviewCommentRow>(
      'SELECT id, user_id, review_id, content, created_at FROM review_comment WHERE review_id = $1 ORDER BY created_at ASC',
      [reviewId]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id), review_id: Number(r.review_id) }));
  },

  // ──────────────── Lists / Collections ────────────────

  async createList(ownerId: number, title: string, description: string | null, isPublic: boolean): Promise<MusicListRow> {
    const { rows } = await socialPool.query<MusicListRow>(
      `INSERT INTO music_list (owner_id, title, description, is_public, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       RETURNING id, owner_id, title, description, is_public, created_at`,
      [ownerId, title, description, isPublic]
    );
    return { ...rows[0], id: Number(rows[0].id), owner_id: Number(rows[0].owner_id) };
  },

  async findPublicLists(): Promise<MusicListRow[]> {
    const { rows } = await socialPool.query<MusicListRow>(
      'SELECT id, owner_id, title, description, is_public, created_at FROM music_list WHERE is_public = true ORDER BY created_at DESC'
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), owner_id: Number(r.owner_id) }));
  },

  async findListById(id: number): Promise<MusicListRow | null> {
    const { rows } = await socialPool.query<MusicListRow>(
      'SELECT id, owner_id, title, description, is_public, created_at FROM music_list WHERE id = $1 LIMIT 1',
      [id]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id), owner_id: Number(rows[0].owner_id) } : null;
  },

  async findListsByOwner(ownerId: number, publicOnly: boolean): Promise<MusicListRow[]> {
    const filter = publicOnly ? 'AND is_public = true' : '';
    const { rows } = await socialPool.query<MusicListRow>(
      `SELECT id, owner_id, title, description, is_public, created_at
       FROM music_list WHERE owner_id = $1 ${filter} ORDER BY created_at DESC`,
      [ownerId]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), owner_id: Number(r.owner_id) }));
  },

  async updateList(listId: number, title: string, description: string | null, isPublic: boolean): Promise<MusicListRow> {
    const { rows } = await socialPool.query<MusicListRow>(
      `UPDATE music_list SET title = $1, description = $2, is_public = $3
       WHERE id = $4
       RETURNING id, owner_id, title, description, is_public, created_at`,
      [title, description, isPublic, listId]
    );
    return { ...rows[0], id: Number(rows[0].id), owner_id: Number(rows[0].owner_id) };
  },

  async deleteListCascade(listId: number): Promise<void> {
    const client = await socialPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM music_list_item WHERE list_id = $1', [listId]);
      await client.query('DELETE FROM music_list WHERE id = $1', [listId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async findListItems(listId: number): Promise<MusicListItemRow[]> {
    const { rows } = await socialPool.query<MusicListItemRow>(
      'SELECT id, list_id, album_id, "position" FROM music_list_item WHERE list_id = $1 ORDER BY "position" ASC, id ASC',
      [listId]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), list_id: Number(r.list_id), album_id: Number(r.album_id) }));
  },

  async addAlbumToList(listId: number, albumId: number): Promise<MusicListItemRow> {
    const existing = await socialPool.query<MusicListItemRow>(
      'SELECT id, list_id, album_id, "position" FROM music_list_item WHERE list_id = $1 AND album_id = $2 LIMIT 1',
      [listId, albumId]
    );
    if (existing.rows[0]) {
      const r = existing.rows[0];
      return { ...r, id: Number(r.id), list_id: Number(r.list_id), album_id: Number(r.album_id) };
    }
    const { rows } = await socialPool.query<MusicListItemRow>(
      `INSERT INTO music_list_item (list_id, album_id, "position")
       VALUES ($1, $2, COALESCE((SELECT MAX("position") FROM music_list_item WHERE list_id = $1), 0) + 1)
       RETURNING id, list_id, album_id, "position"`,
      [listId, albumId]
    );
    const r = rows[0];
    return { ...r, id: Number(r.id), list_id: Number(r.list_id), album_id: Number(r.album_id) };
  },

  async removeAlbumFromList(listId: number, albumId: number): Promise<void> {
    await socialPool.query('DELETE FROM music_list_item WHERE list_id = $1 AND album_id = $2', [
      listId,
      albumId,
    ]);
  },

  // ──────────────── Follows ────────────────

  async findFollow(followerId: number, followingId: number): Promise<FollowRow | null> {
    const { rows } = await socialPool.query<FollowRow>(
      'SELECT id, follower_id, following_id, status, created_at FROM follow WHERE follower_id = $1 AND following_id = $2 LIMIT 1',
      [followerId, followingId]
    );
    return rows[0]
      ? { ...rows[0], id: Number(rows[0].id), follower_id: Number(rows[0].follower_id), following_id: Number(rows[0].following_id) }
      : null;
  },

  async findFollowById(id: number): Promise<FollowRow | null> {
    const { rows } = await socialPool.query<FollowRow>(
      'SELECT id, follower_id, following_id, status, created_at FROM follow WHERE id = $1 LIMIT 1',
      [id]
    );
    return rows[0]
      ? { ...rows[0], id: Number(rows[0].id), follower_id: Number(rows[0].follower_id), following_id: Number(rows[0].following_id) }
      : null;
  },

  async createFollowIfAbsent(followerId: number, followingId: number, status: string): Promise<{ row: FollowRow; created: boolean }> {
    const existing = await this.findFollow(followerId, followingId);
    if (existing) return { row: existing, created: false };

    const { rows } = await socialPool.query<FollowRow>(
      `INSERT INTO follow (follower_id, following_id, status, created_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING id, follower_id, following_id, status, created_at`,
      [followerId, followingId, status]
    );
    const r = rows[0];
    return {
      row: { ...r, id: Number(r.id), follower_id: Number(r.follower_id), following_id: Number(r.following_id) },
      created: true,
    };
  },

  async updateFollowStatus(id: number, status: string): Promise<void> {
    await socialPool.query('UPDATE follow SET status = $1 WHERE id = $2', [status, id]);
  },

  async deleteFollowById(id: number): Promise<void> {
    await socialPool.query('DELETE FROM follow WHERE id = $1', [id]);
  },

  async deleteFollowPair(followerId: number, followingId: number): Promise<void> {
    await socialPool.query('DELETE FROM follow WHERE follower_id = $1 AND following_id = $2', [
      followerId,
      followingId,
    ]);
  },

  async findFollowers(followingId: number, status: string): Promise<FollowRow[]> {
    const { rows } = await socialPool.query<FollowRow>(
      'SELECT id, follower_id, following_id, status, created_at FROM follow WHERE following_id = $1 AND status = $2 ORDER BY created_at DESC',
      [followingId, status]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), follower_id: Number(r.follower_id), following_id: Number(r.following_id) }));
  },

  async findFollowing(followerId: number, status: string): Promise<FollowRow[]> {
    const { rows } = await socialPool.query<FollowRow>(
      'SELECT id, follower_id, following_id, status, created_at FROM follow WHERE follower_id = $1 AND status = $2 ORDER BY created_at DESC',
      [followerId, status]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), follower_id: Number(r.follower_id), following_id: Number(r.following_id) }));
  },

  // ──────────────── Activities & Notifications ────────────────

  async createActivity(params: {
    userId: number;
    actorId: number;
    actorUsername: string;
    type: string;
    data: string | null;
  }): Promise<void> {
    await socialPool.query(
      `INSERT INTO activity (user_id, actor_id, actor_username, type, data, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      [params.userId, params.actorId, params.actorUsername, params.type, params.data]
    );
  },

  async findActivities(userId: number, page: number, size: number): Promise<ActivityRow[]> {
    const offset = Math.max(0, page) * Math.max(1, size);
    const { rows } = await socialPool.query<ActivityRow>(
      `SELECT id, user_id, actor_id, actor_username, type, data, created_at
       FROM activity WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, Math.max(1, Math.min(size, 50)), offset]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id), actor_id: Number(r.actor_id) }));
  },

  async createNotification(params: {
    userId: number;
    type: string;
    message: string;
    data: string | null;
  }): Promise<NotificationRow> {
    const { rows } = await socialPool.query<NotificationRow>(
      `INSERT INTO notification (user_id, type, message, data, read, created_at)
       VALUES ($1, $2, $3, $4, false, NOW())
       RETURNING id, user_id, type, message, data, read, created_at`,
      [params.userId, params.type, params.message, params.data]
    );
    return { ...rows[0], id: Number(rows[0].id), user_id: Number(rows[0].user_id) };
  },

  async findNotifications(userId: number): Promise<NotificationRow[]> {
    const { rows } = await socialPool.query<NotificationRow>(
      'SELECT id, user_id, type, message, data, read, created_at FROM notification WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), user_id: Number(r.user_id) }));
  },

  async findNotificationById(id: number): Promise<NotificationRow | null> {
    const { rows } = await socialPool.query<NotificationRow>(
      'SELECT id, user_id, type, message, data, read, created_at FROM notification WHERE id = $1 LIMIT 1',
      [id]
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id), user_id: Number(rows[0].user_id) } : null;
  },

  async markNotificationRead(id: number): Promise<void> {
    await socialPool.query('UPDATE notification SET read = true WHERE id = $1', [id]);
  },

  async countUnreadNotifications(userId: number): Promise<number> {
    const { rows } = await socialPool.query<{ cnt: string }>(
      'SELECT COUNT(*) AS cnt FROM notification WHERE user_id = $1 AND read = false',
      [userId]
    );
    return Number(rows[0]?.cnt ?? 0);
  },

  // ──────────────── Direct Messages ────────────────

  async createDirectMessage(senderId: number, recipientId: number, content: string): Promise<DirectMessageRow> {
    const { rows } = await socialPool.query<DirectMessageRow>(
      `INSERT INTO direct_message (sender_id, recipient_id, content, sent_at, is_read)
       VALUES ($1, $2, $3, NOW(), false)
       RETURNING id, sender_id, recipient_id, content, sent_at, is_read, read_at`,
      [senderId, recipientId, content]
    );
    const r = rows[0];
    return { ...r, id: Number(r.id), sender_id: Number(r.sender_id), recipient_id: Number(r.recipient_id) };
  },

  async findAllMessagesForUser(userId: number): Promise<DirectMessageRow[]> {
    const { rows } = await socialPool.query<DirectMessageRow>(
      `SELECT id, sender_id, recipient_id, content, sent_at, is_read, read_at
       FROM direct_message
       WHERE sender_id = $1 OR recipient_id = $1
       ORDER BY sent_at DESC`,
      [userId]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), sender_id: Number(r.sender_id), recipient_id: Number(r.recipient_id) }));
  },

  async findConversationMessages(userA: number, userB: number): Promise<DirectMessageRow[]> {
    const { rows } = await socialPool.query<DirectMessageRow>(
      `SELECT id, sender_id, recipient_id, content, sent_at, is_read, read_at
       FROM direct_message
       WHERE (sender_id = $1 AND recipient_id = $2)
          OR (sender_id = $2 AND recipient_id = $1)
       ORDER BY sent_at ASC`,
      [userA, userB]
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), sender_id: Number(r.sender_id), recipient_id: Number(r.recipient_id) }));
  },

  async markConversationAsRead(recipientId: number, senderId: number): Promise<number> {
    const { rowCount } = await socialPool.query(
      `UPDATE direct_message
       SET is_read = true, read_at = NOW()
       WHERE recipient_id = $1 AND sender_id = $2 AND is_read = false`,
      [recipientId, senderId]
    );
    return rowCount ?? 0;
  },

  async countUnreadMessagesTotal(recipientId: number): Promise<number> {
    const { rows } = await socialPool.query<{ cnt: string }>(
      'SELECT COUNT(*) AS cnt FROM direct_message WHERE recipient_id = $1 AND is_read = false',
      [recipientId]
    );
    return Number(rows[0]?.cnt ?? 0);
  },

  async countUnreadMessagesFromSender(recipientId: number, senderId: number): Promise<number> {
    const { rows } = await socialPool.query<{ cnt: string }>(
      'SELECT COUNT(*) AS cnt FROM direct_message WHERE recipient_id = $1 AND sender_id = $2 AND is_read = false',
      [recipientId, senderId]
    );
    return Number(rows[0]?.cnt ?? 0);
  },
};
