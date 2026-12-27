import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { requireAuthMiddleware } from '../../middleware/authMiddleware';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { socialService } from './social.service';

const reviewSchema = z.object({
  albumId: z.coerce.number().int().positive('Album ID is required'),
  rating: z.coerce.number().min(1, 'Rating must be at least 1').max(5, 'Rating cannot exceed 5').optional().nullable(),
  content: z.string().optional().nullable(),
});

const rateSchema = z.object({
  albumId: z.coerce.number().int().positive('Album ID is required'),
  rating: z.coerce.number().min(1, 'Rating must be at least 1').max(5, 'Rating cannot exceed 5'),
});

const commentSchema = z.object({
  content: z.string().trim().min(1, 'Content is required'),
});

const listSchema = z.object({
  title: z.string().trim().min(1, 'Title is required'),
  description: z.string().optional().nullable(),
  isPublic: z.boolean().default(false),
});

const messageSchema = z.object({
  content: z.string().trim().min(1, 'Content is required'),
});

function parseId(raw: string, label = 'Resource'): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) throw new AppError(404, `${label} not found`);
  return num;
}

export const socialRouter = Router();

// ──────────────── Reviews ────────────────

socialRouter.post(
  '/api/reviews',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = reviewSchema.parse(req.body);
    const review = await socialService.saveReview(
      req.auth?.username,
      body.albumId,
      body.rating,
      body.content
    );
    res.json(review);
  })
);

socialRouter.post(
  '/api/reviews/rate',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = rateSchema.parse(req.body);
    const review = await socialService.saveRating(req.auth?.username, body.albumId, body.rating);
    res.json(review);
  })
);

socialRouter.delete(
  '/api/reviews/rate/album/:albumId',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.removeRating(req.auth?.username, parseId(req.params.albumId, 'Album'));
    res.status(204).end();
  })
);

socialRouter.get(
  '/api/reviews/album/:albumId',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getAlbumReviews(parseId(req.params.albumId, 'Album')));
  })
);

socialRouter.get(
  '/api/reviews/user/:userId',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getUserReviews(parseId(req.params.userId, 'User')));
  })
);

socialRouter.get(
  '/api/reviews/:reviewId/is-liked',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(
      await socialService.isReviewLiked(req.auth?.username, parseId(req.params.reviewId, 'Review'))
    );
  })
);

socialRouter.post(
  '/api/reviews/:reviewId/like',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.likeReview(req.auth?.username, parseId(req.params.reviewId, 'Review'));
    res.status(204).end();
  })
);

socialRouter.delete(
  '/api/reviews/:reviewId/like',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.unlikeReview(req.auth?.username, parseId(req.params.reviewId, 'Review'));
    res.status(204).end();
  })
);

socialRouter.get(
  '/api/reviews/:reviewId/likes',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getReviewLikeCount(parseId(req.params.reviewId, 'Review')));
  })
);

socialRouter.post(
  '/api/reviews/:reviewId/comments',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = commentSchema.parse(req.body);
    res.json(
      await socialService.addReviewComment(
        req.auth?.username,
        parseId(req.params.reviewId, 'Review'),
        body.content
      )
    );
  })
);

socialRouter.get(
  '/api/reviews/:reviewId/comments',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getReviewComments(parseId(req.params.reviewId, 'Review')));
  })
);

socialRouter.delete(
  '/api/reviews/:id',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.deleteReview(req.auth?.username, parseId(req.params.id, 'Review'));
    res.status(204).end();
  })
);

// ──────────────── Lists / Collections ────────────────

socialRouter.post(
  '/api/lists',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = listSchema.parse(req.body);
    res.json(await socialService.createList(req.auth?.username, body));
  })
);

socialRouter.get(
  ['/api/lists', '/api/lists/public'],
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(await socialService.getPublicLists());
  })
);

socialRouter.get(
  '/api/lists/mine',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getMyLists(req.auth?.username));
  })
);

socialRouter.get(
  '/api/lists/user/:username',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getUserLists(req.params.username, req.auth?.username));
  })
);

socialRouter.get(
  '/api/lists/:listId(\\d+)',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(
      await socialService.getListById(parseId(req.params.listId, 'List'), req.auth?.username)
    );
  })
);

socialRouter.get(
  '/api/lists/:listId(\\d+)/albums',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(
      await socialService.getListAlbums(parseId(req.params.listId, 'List'), req.auth?.username)
    );
  })
);

socialRouter.post(
  '/api/lists/:listId(\\d+)/albums/:albumId(\\d+)',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(
      await socialService.addAlbumToList(
        req.auth?.username,
        parseId(req.params.listId, 'List'),
        parseId(req.params.albumId, 'Album')
      )
    );
  })
);

socialRouter.delete(
  '/api/lists/:listId(\\d+)/albums/:albumId(\\d+)',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.removeAlbumFromList(
      req.auth?.username,
      parseId(req.params.listId, 'List'),
      parseId(req.params.albumId, 'Album')
    );
    res.status(204).end();
  })
);

socialRouter.put(
  '/api/lists/:listId(\\d+)',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = listSchema.parse(req.body);
    res.json(
      await socialService.updateList(req.auth?.username, parseId(req.params.listId, 'List'), body)
    );
  })
);

socialRouter.delete(
  '/api/lists/:listId(\\d+)',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.deleteList(req.auth?.username, parseId(req.params.listId, 'List'));
    res.status(204).end();
  })
);

// ──────────────── Follows & Requests ────────────────

socialRouter.get(
  '/api/users/follow-requests/pending',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getPendingFollowRequests(req.auth?.username));
  })
);

socialRouter.post(
  '/api/users/follow-requests/:requestId/accept',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(
      await socialService.acceptFollowRequest(
        req.auth?.username,
        parseId(req.params.requestId, 'Follow request')
      )
    );
  })
);

socialRouter.post(
  '/api/users/follow-requests/:requestId/decline',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.declineFollowRequest(
      req.auth?.username,
      parseId(req.params.requestId, 'Follow request')
    );
    res.status(204).end();
  })
);

socialRouter.post(
  '/api/users/:username/follow',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.followUser(req.auth?.username, req.params.username));
  })
);

socialRouter.delete(
  '/api/users/:username/follow',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.unfollowUser(req.auth?.username, req.params.username);
    res.status(204).end();
  })
);

socialRouter.get(
  '/api/users/:username/followers',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getFollowers(req.params.username, req.auth?.username));
  })
);

socialRouter.get(
  '/api/users/:username/following',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getFollowing(req.params.username, req.auth?.username));
  })
);

socialRouter.get(
  '/api/users/:username/is-following',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.isFollowing(req.auth?.username, req.params.username));
  })
);

socialRouter.get(
  '/api/users/:username/follow-status',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getFollowStatus(req.auth?.username, req.params.username));
  })
);

// ──────────────── Feed & Notifications ────────────────

socialRouter.get(
  '/api/feed',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const page = Number(req.query.page ?? 0);
    const size = Number(req.query.size ?? 20);
    res.json(await socialService.getActivityFeed(req.auth?.username, page, size));
  })
);

socialRouter.get(
  '/api/notifications',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getNotifications(req.auth?.username));
  })
);

socialRouter.get(
  '/api/notifications/unread-count',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getUnreadNotificationsCount(req.auth?.username));
  })
);

socialRouter.post(
  '/api/notifications/:id/read',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.markNotificationRead(
      req.auth?.username,
      parseId(req.params.id, 'Notification')
    );
    res.status(204).end();
  })
);

// ──────────────── Direct Messages ────────────────

socialRouter.get(
  '/api/messages/conversations',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getConversations(req.auth?.username));
  })
);

socialRouter.get(
  '/api/messages/unread-count',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getUnreadMessageCount(req.auth?.username));
  })
);

socialRouter.get(
  '/api/messages/:username/check',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.checkRecipient(req.auth?.username, req.params.username));
  })
);

socialRouter.post(
  '/api/messages/:username/read',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    await socialService.markConversationAsRead(req.auth?.username, req.params.username);
    res.status(204).end();
  })
);

socialRouter.post(
  '/api/messages/:username',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    const body = messageSchema.parse(req.body);
    res.json(
      await socialService.sendMessage(req.auth?.username, req.params.username, body.content)
    );
  })
);

socialRouter.get(
  '/api/messages/:username',
  requireAuthMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await socialService.getConversation(req.auth?.username, req.params.username));
  })
);
