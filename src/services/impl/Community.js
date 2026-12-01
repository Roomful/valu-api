// ===========================================================================
// Community — 5 functions, channel `roomful`.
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
// ===========================================================================
import { ok, rpc, raw, str, limit, invalid, isAckError } from './support.js';

// search-my-communities filter → community:searchCommunities filter.
const MY_FILTERS = { all: 'joined', pinned: 'pinned' };

/** `@[community:communityId|Name]`, the link Valu Social opens; same grammar as its formatEntityTag. */
export function communityTag(communityId, title) {
  const label = String(title ?? '').replace(/[|[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return `@[community:${communityId}|${label || communityId}]`;
}

const describe = (community) => ({ ...community, tag: communityTag(community.communityId, community.communityTitle) });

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

    .define('Community.get-posts', (params, ctx) => {
      const channelId = str(params.channelId);
      const subChannelId = str(params.subChannelId);
      const communityId = str(params.communityId);
      return rpc(ctx, 'channel:listMessagesWithEngagement', {
        channelId,
        subChannelId,
        limit: limit(params.limit, 10),
        afterMessageId: str(params.afterMessageId),
      }, (data) => ({
        rootChannelId: channelId,
        messages: data.messages ?? [],
        // Echoed back so a caller can address the next page — and build an
        // entity link — without having kept the request.
        ...(communityId ? { communityId } : {}),
        ...(subChannelId ? { subChannelId } : {}),
      }));
    });

  return registry;
}
