// ===========================================================================
// Community — 10 functions, channel `roomful`.
//
// The first four were already server tools. Two notes carried over from them:
//
//   get-community-info uses `community:getInfoAndSubscribe`, which SUBSCRIBES
//   the caller as a side effect. That is what the app does and what the name
//   says; it is a read with a subscription, not a pure read.
//
//   get-channels stamps `rootChannelId` onto every channel. Sub-channels are
//   addressed as (rootChannelId, subChannelId), and a caller that only kept
//   `channelId` cannot reconstruct which root it came from.
//
//   search-my-communities (2026-12-01) is Rooms.search-my-rooms for
//   communities, and answers as Valu Social's CommunityService does: "all" and
//   "pinned" are `community:searchCommunities` slices, "invites" are the user's
//   pending `request:listRequests` of type Community (offset-paged, so the
//   cursor is the next offset). Every community carries its entity `tag`.
//
//   create-post and create-comment (2026-12-29) send what the app's post
//   editor and comment box send. The server applies the channel's "who can
//   post" setting, which is about posts only. `channel:createMessage` serves
//   every kind of channel, so two checks are made here first: the channel must
//   hold this community's posts (`community:write` does not cover chats), and
//   the user must have joined the community, as in the app.
//
//   get-comments (2026-12-29): a post's comments are messages of a channel of
//   their own. Its id is asked for, not read off the post, because the server
//   writes it there some time after the first comment. A post without such a
//   channel gets one, as when the app opens the post.
//
//   get-posts, get-post and get-comments answer for channels that hold posts or
//   comments, and refuse every other kind.
//
//   valusocial-web's CommunityService does all of this the same way.
// ===========================================================================
import { ERROR_CODES } from '../../Errors.js';
import { ok, rpc, raw, str, ids, list, limit, invalid, fail, isAckError } from './support.js';

// search-my-communities filter → community:searchCommunities filter.
const MY_FILTERS = { all: 'joined', pinned: 'pinned' };

/** `@[community:communityId|Name]`, the link Valu Social opens; same grammar as its formatEntityTag. */
export function communityTag(communityId, title) {
  const label = String(title ?? '').replace(/[|[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return `@[community:${communityId}|${label || communityId}]`;
}

/** `channel:createMessage` messageType of a message its author wrote. */
const MESSAGE_TYPE_MY = 0;

/** The kinds of channel that hold posts, or the comments below them. */
const POST_CHANNELS = ['communityChannel', 'communityPost', 'communityComment'];

/** The community whose posts a channel holds, from `communityChannel:{networkId}:{communityId}:{channelId}`; null for any other channel. */
function communityIdOf(channel) {
  const [type, , communityId] = str(channel?.sourceString).split(':');
  return type === 'communityChannel' ? communityId : null;
}

const describe = (community) => ({ ...community, tag: communityTag(community.communityId, community.communityTitle) });

/** The server counts a post's comments from the first one on, and sends no count before it. */
const withCommentCount = (post) => ({ ...post, commentCount: post.threadMessageCount || 0 });

/** The ack for the first of these params that is missing or blank, or null. */
function refuseBlank(params, names) {
  const blank = names.find((name) => !str(params[name]).trim());
  return blank ? invalid(`${blank} is required`) : null;
}

/** The ack that refuses to write in this channel (see the top of the file), or null. */
async function refuseNonMember(ctx, { communityId, channelId }, message) {
  const info = await raw(ctx, 'community:getChannelInfoAndSubscribe', { communityId, channelId });
  if (isAckError(info)) return info;
  if (communityIdOf(info.data?.channel) !== communityId) return invalid('channelId is not a channel of this community');
  return info.data.communityRole ? null : fail(ERROR_CODES.NO_PERMISSIONS, message);
}

/** Messages of a channel that holds posts or comments, newest first. */
async function listMessages(ctx, payload) {
  const ack = await raw(ctx, 'channel:listMessagesWithEngagement', payload);
  if (isAckError(ack)) return ack;
  const [kind] = str(ack.data?.channelSource).split(':');
  if (!POST_CHANNELS.includes(kind)) return invalid('channelId is not a community channel');
  return ok({ ...ack.data, messages: list(ack.data.messages) });
}

async function loadPost(ctx, { channelId, postId }) {
  const ack = await listMessages(ctx, { channelId, messageId: postId, direction: 'single', limit: 1 });
  if (isAckError(ack)) return ack;
  const [post] = ack.data.messages;
  // For a channel without posts the server answers an empty list, not an error.
  return post ? ok({ post: withCommentCount(post) }) : fail(ERROR_CODES.MESSAGE_NOT_FOUND, 'Post not found');
}

/** The channel a post's comments are messages of; the server creates it when there is none. */
const openComments = (ctx, { channelId, postId }) =>
  rpc(ctx, 'channel:getThreadChannelForMessage', { channelId, messageId: postId }, ({ channel }) => channel);

async function myInvitations(params, ctx) {
  const offset = Math.max(0, Math.trunc(Number(params.cursor)) || 0);
  const size = limit(params.size, 10);
  const ack = await raw(ctx, 'request:listRequests', { type: 'Community', offset, size });
  if (isAckError(ack)) return ack;
  const requests = ack.data?.requests ?? [];
  const networkId = String(ctx.socket.networkId ?? '');
  const communities = requests
    .filter((r) => r?.type === 'Community' && r.status === 'pending' && r.data?.communityId)
    .filter((r) => !networkId || !r.networkId || String(r.networkId) === networkId)
    .map((r) => describe({
      communityId: r.data.communityId,
      communityTitle: r.data.communityTitle || '',
      thumbnailId: r.data.thumbnailId || '',
      networkId: r.networkId || '',
      invitation: {
        invitationId: r.id,
        initiatorUserId: r.initiatorUserId,
        role: r.data.communityRole || 'Participant',
        message: r.message || '',
        invitedAt: r.created,
      },
    }));
  return ok({ communities, nextCursor: requests.length >= size ? String(offset + size) : '' });
}

export function register(registry) {
  registry
    .define('Community.search-communities', (params, ctx) => rpc(ctx, 'community:searchOpenCommunities', {
      query: str(params.query),
      limit: limit(params.limit, 10),
      afterCommunityId: str(params.afterCommunityId),
    }, (data) => ({ communities: data.communities ?? [] })))

    .define('Community.search-my-communities', (params, ctx) => {
      if (params.filter === 'invites') return myInvitations(params, ctx);
      const filter = MY_FILTERS[params.filter];
      if (!filter) return invalid(`filter must be "all", "pinned" or "invites", got "${params.filter}"`);
      return rpc(ctx, 'community:searchCommunities', {
        query: str(params.query),
        filter,
        cursor: str(params.cursor),
        limit: limit(params.size, 10),
      }, (data) => ({
        // The joined slice also carries nameless system memberships nobody joined.
        communities: (data.communities ?? [])
          .filter((c) => c?.communityId && String(c.communityTitle ?? '').trim())
          .map(describe),
        nextCursor: data.nextCursor || '',
      }));
    })

    .define('Community.get-community-info', (params, ctx) =>
      rpc(ctx, 'community:getInfoAndSubscribe', { communityId: str(params.communityId) },
        (data) => ({ community: data.community ?? null })))

    .define('Community.get-channels', (params, ctx) => {
      const communityId = str(params.communityId);
      return rpc(ctx, 'community:searchCommunityChannels', {
        communityId,
        limit: limit(params.limit, 100),
      }, (data) => ({
        communityId,
        channels: (data.channels ?? []).map((ch) => ({ ...ch, rootChannelId: ch.channelId })),
      }));
    })

    // Every level in one flat list: a sub-channel names its parents in
    // `parentSubChannelPath`. `rootChannelId` is stamped as on get-channels.
    .define('Community.get-sub-channels', (params, ctx) => {
      const rootChannelId = str(params.channelId);
      return rpc(ctx, 'channel:listSubChannels', {
        channelId: rootChannelId,
        parentSubChannelId: '',
        fetchNested: true,
      }, (data) => ({
        rootChannelId,
        subChannels: list(data.subChannels).map((sub) => ({ ...sub, rootChannelId })),
      }));
    })

    .define('Community.create-post', async (params, ctx) => {
      const { communityId, channelId, title } = params;
      const subChannelId = str(params.subChannelId);
      const refused = refuseBlank(params, ['communityId', 'channelId', 'title'])
        ?? await refuseNonMember(ctx, { communityId, channelId }, 'Join the community to post in it');
      if (refused) return refused;

      return rpc(ctx, 'channel:createMessage', {
        channelId,
        subChannelId,
        messageTitle: title,
        messageBody: str(params.body),
        messageType: MESSAGE_TYPE_MY,
        attachmentIds: ids(params.resourceIds),
      }, ({ message }) => ({
        communityId,
        rootChannelId: channelId,
        ...(subChannelId ? { subChannelId } : {}),
        messageId: message.messageId,
        createdAt: message.created,
      }));
    })

    .define('Community.get-posts', async (params, ctx) => {
      const channelId = str(params.channelId);
      const subChannelId = str(params.subChannelId);
      const communityId = str(params.communityId);
      const before = str(params.beforeMessageId);
      const page = await listMessages(ctx, {
        channelId,
        subChannelId,
        limit: limit(params.limit, 10),
        ...(before ? { messageId: before, direction: 'before' } : { afterMessageId: str(params.afterMessageId) }),
      });
      if (isAckError(page)) return page;
      return ok({
        rootChannelId: channelId,
        messages: page.data.messages.map(withCommentCount),
        // The server sets only the one of the direction it went.
        hasMore: Boolean(page.data.hasPrevious || page.data.hasNext),
        // Echoed back so a caller can address the next page — and build an
        // entity link — without having kept the request.
        ...(communityId ? { communityId } : {}),
        ...(subChannelId ? { subChannelId } : {}),
      });
    })

    .define('Community.get-post', async (params, ctx) =>
      refuseBlank(params, ['channelId', 'postId']) ?? loadPost(ctx, params))

    // Oldest first, as the app shows them; the server sends each page newest first.
    .define('Community.get-comments', async (params, ctx) => {
      const refused = refuseBlank(params, ['channelId', 'postId']);
      if (refused) return refused;

      const comments = await openComments(ctx, params);
      if (isAckError(comments)) return comments;
      const page = await listMessages(ctx, {
        channelId: comments.data.channelId,
        messageId: str(params.afterCommentId),
        direction: 'after',
        limit: limit(params.limit, 20),
      });
      if (isAckError(page)) return page;
      return ok({
        comments: [...page.data.messages].reverse().map((comment) => ({ ...comment, commentId: comment.messageId })),
        commentCount: page.data.total,
        hasMore: page.data.hasNext,
      });
    })

    .define('Community.create-comment', async (params, ctx) => {
      const refused = refuseBlank(params, ['communityId', 'channelId', 'postId', 'body'])
        ?? await refuseNonMember(ctx, params, 'Join the community to comment in it');
      if (refused) return refused;

      // As in the app, which hides the comment box of a blocked post.
      const loaded = await loadPost(ctx, params);
      if (isAckError(loaded)) return loaded;
      if (loaded.data.post.isBlocked) return fail(ERROR_CODES.NO_PERMISSIONS, 'This post is blocked');

      const comments = await openComments(ctx, params);
      if (isAckError(comments)) return comments;
      return rpc(ctx, 'channel:createMessage', {
        channelId: comments.data.channelId,
        messageBody: params.body,
        messageType: MESSAGE_TYPE_MY,
        replyMessageId: str(params.replyToCommentId),
      }, ({ message }) => ({ commentId: message.messageId, createdAt: message.created }));
    });

  return registry;
}
