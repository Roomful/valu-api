// ===========================================================================
// The per-function conformance suite — Phase 2's exit criterion.
//
// "84 functions, each with a conformance test that runs unchanged against the
// browser adapter and the node adapter." This is that suite: ONE table, run
// twice (test/conformance.test.js), with nothing adapter-specific in it. If a
// function behaves differently on the two adapters, exactly one of the two
// runs fails and the table says which function.
//
// Each case scripts the calls its function is allowed to make and asserts what
// went out and what came back. A case that scripts an RPC the function does
// not make is harmless; a function that makes one the case did not script gets
// a 404 from the Responder, and its assertion fails — which is the point.
//
// The table is checked for COVERAGE at the end: every function in the registry
// must have a case, so a Phase 3 addition cannot land untested.
// ===========================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ServiceClient } from '../../src/services/ServiceClient.js';
import { ServiceRegistry } from '../../src/services/registry.js';
import { registerAll } from '../../src/services/impl/index.js';
import { SocketTransport } from '../../src/transport/SocketTransport.js';
import { findDescriptor, SERVICE_DESCRIPTORS } from '../../src/services/descriptors.js';
import { ERROR_CODES } from '../../src/Errors.js';
import { Responder, FakeAppState, fakeFetch } from '../helpers/fakes.js';
import { computeDateRange } from '../../src/services/impl/Events.js';

const APPLICATION_ID = 'app-1';
const CONFIG = { webBase: 'https://valu.test', apiGate: 'https://api.valu.test' };
/** A fixed instant, so `Time.get-local-time` and the calendar are assertable. */
const NOW = () => new Date('2026-06-15T12:34:56.789Z');

const ok = (data) => ({ data });

// --- shared scripts --------------------------------------------------------
// Several functions read the same room. Scripting it once keeps the cases
// about the function rather than about the room.

const ROOM_PROPS = {
  'room:listProps': ok({
    props: [
      { id: 'p-1', title: '', assetTitle: 'Gold Frame', assetId: 'a-1', tags: ['team', 'floor0'], contentCount: 0, assetAttributes: { contentType: 'image', thumbnailCount: 1, invokeType: '' } },
      { id: 'p-2', title: 'Our Team', assetTitle: 'Sign', assetId: 'a-2', tags: ['team', 'floor0'], contentCount: 0, assetAttributes: {} },
      { id: 'p-3', title: '', assetTitle: 'Logo Frame', assetId: 'a-1', tags: ['logo'], contentCount: 0, assetAttributes: { contentType: 'image', logoCount: 1 } },
    ],
  }),
  'room:getRoom': ok({ settings: { params: {} }, stories: [] }),
  'asset:getPropAsset': (payload) => ok({ asset: { id: payload.assetId, tags: payload.assetId === 'a-2' ? ['Text'] : ['Frame'] } }),
};

/** What `community:getChannelInfoAndSubscribe` answers for a member of c-1, about its channel ch-1. */
const communityChannel = ({ sourceString = 'communityChannel:roomful:c-1:ch-1', communityRole = 'Participant', writePolicy = 'All' } = {}) =>
  ok({ channel: { channelId: 'ch-1', sourceString }, settings: { writePolicy }, communityRole });

/** What `channel:listMessagesWithEngagement` answers for the channel ch-1 of c-1, or for the channel `channelSource` names. */
const messages = (list, { channelSource = 'communityChannel:roomful:c-1:ch-1', ...page } = {}) =>
  ok({ messages: list, hasPrevious: false, hasNext: false, total: list?.length ?? 0, channelSource, ...page });

/** The comments of the post m-1 are messages of the channel t-1. */
const COMMENTS_SOURCE = 'communityPost:roomful:c-1:ch-1:m-1';
const COMMENTS_CHANNEL = { 'channel:getThreadChannelForMessage': ok({ channel: { channelId: 't-1', sourceString: COMMENTS_SOURCE } }) };

const PROP_SAVE = {
  'room:getProp': (payload) => ok({ prop: { id: payload.propId, title: 'old', customParams: {}, styleId: 's', panelId: 'pa' } }),
  'room:updateProp': ok({}),
};

const UPLOAD = {
  'resource:create': ok({ resource: { id: 'res-new' } }),
  'resource:getUploadLink': ok({ url: 'https://bucket.valu.test/upload/1' }),
  'resource:completeUploadLink': ok({}),
};

const FILE = { name: 'poster.png', contentType: 'image/png', bytes: new Uint8Array([1, 2, 3, 4]) };

// ===========================================================================
// The table. One entry per implemented function.
// ===========================================================================
export const CASES = [
  // --- Users ---------------------------------------------------------------
  {
    key: 'Users.current',
    params: {},
    rpc: { 'social:getUsersSimpleInfo': ok({ users: [{ id: 'user-1', name: 'Ada' }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.user.id, 'user-1');
      assert.deepEqual(calls[0].data, { ids: ['user-1'] });
    },
  },
  {
    key: 'Users.get',
    params: { userId: 'u-9' },
    rpc: { 'social:getUsersSimpleInfo': ok({ users: [{ id: 'u-9' }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.user.id, 'u-9');
      assert.deepEqual(calls[0].data, { ids: ['u-9'] });
    },
  },
  {
    key: 'Users.get',
    name: 'answers 400 when the user is not there',
    params: { userId: 'ghost' },
    rpc: { 'social:getUsersSimpleInfo': ok({ users: [] }) },
    expect: ({ ack }) => assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS),
  },
  {
    key: 'Users.search-users',
    params: { filter: 'contacts', query: 'ada' },
    rpc: { 'social:searchUserFriends': ok({ users: [{ id: 'u-1' }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.users.length, 1);
      assert.deepEqual(calls[0].data, { offset: 0, size: 10, query: 'ada', forUser: 'user-1' });
    },
  },
  {
    key: 'Users.search-users',
    name: 'the filter picks the RPC',
    params: { filter: 'followers', query: '' },
    rpc: { 'social:searchUserFollowers': ok({ users: [] }) },
    expect: ({ calls }) => assert.equal(calls[0].ns, 'social:searchUserFollowers'),
  },
  {
    key: 'Users.find-user',
    params: { query: 'ada' },
    rpc: { 'social:getSuggestedFriends': ok({ users: [{ id: 'u-2' }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.users[0].id, 'u-2');
      assert.deepEqual(calls[0].data, { query: 'ada', offset: 0, size: 10 });
    },
  },
  {
    key: 'Users.send-connection-request',
    params: { userId: 'u-3' },
    rpc: { 'social:sendRequest': ok({}) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data, {});
      assert.deepEqual(calls[0].data, { targetUser: 'u-3' });
    },
  },
  {
    key: 'Users.accept-connection-request',
    params: { userId: 'u-3' },
    rpc: { 'social:acceptRequest': ok({}) },
    expect: ({ calls }) => assert.deepEqual(calls[0].data, { targetUser: 'u-3' }),
  },
  {
    key: 'Users.decline-connection-request',
    params: { userId: 'u-3' },
    rpc: { 'social:declineRequest': ok({}) },
    expect: ({ calls }) => assert.equal(calls[0].ns, 'social:declineRequest'),
  },
  {
    key: 'Users.cancel-connection-request',
    params: { userId: 'u-3' },
    rpc: { 'social:deleteRequest': ok({}) },
    expect: ({ calls }) => assert.equal(calls[0].ns, 'social:deleteRequest'),
  },
  {
    // The SDK-declared read (scripts/extensions.js). Two RPCs: the rows, then
    // ONE batched lookup of everybody named in them.
    key: 'Users.list-connection-requests',
    params: { size: 2 },
    rpc: {
      'request:listRequests': ok({
        requests: [
          { id: 'r-1', initiatorUserId: 'u-7' },
          { id: 'r-2', initiatorUserId: 'u-8' },
        ],
      }),
      'social:getUsersSimpleInfo': ok({ users: [{ id: 'u-7' }, { id: 'u-8' }] }),
    },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, {
        type: 'Connection', category: 'received', status: 'pending', offset: 0, size: 2,
      });
      assert.equal(calls.length, 2, 'one lookup for the whole page, not one per row');
      assert.deepEqual(calls[1].data, { ids: ['u-7', 'u-8'] });
      assert.deepEqual(ack.data.users, [{ id: 'u-7' }, { id: 'u-8' }]);
      // A full page means there may be another: the FE's rule, kept.
      assert.equal(ack.data.hasMore, true);
    },
  },
  {
    key: 'Users.list-connection-requests',
    name: 'an empty page asks nobody who anybody is',
    params: {},
    rpc: { 'request:listRequests': ok({ requests: [] }) },
    expect: ({ ack, calls }) => {
      assert.equal(calls.length, 1);
      assert.deepEqual(ack.data, { requests: [], users: [], hasMore: false });
    },
  },

  // --- Networks ------------------------------------------------------------
  {
    key: 'Networks.get-current-network',
    params: {},
    rpc: { 'network:getNetworkInfoForUser': ok({ fullName: 'Roomful' }) },
    expect: ({ ack }) => assert.deepEqual(ack.data, { networkId: 'roomful', name: 'Roomful' }),
  },
  {
    key: 'Networks.get-current-network',
    name: 'a failed name lookup still answers the id',
    params: {},
    rpc: { 'network:getNetworkInfoForUser': { error: { status: true, code: 500, message: 'nope' } } },
    expect: ({ ack }) => {
      assert.equal(ack.error, undefined, 'the id is known regardless — this is a partial answer, not a failure');
      assert.equal(ack.data.networkId, 'roomful');
      assert.equal(ack.data.name, null);
      assert.match(ack.data.warning, /nope/);
    },
  },

  // --- Groups --------------------------------------------------------------
  {
    key: 'Groups.list-groups',
    params: { query: 'eng' },
    rpc: { 'group:searchUserGroups': ok({ searchResult: [{ groupId: 'g-1', groupName: 'Eng' }], hasMore: true, cursor: 'c1' }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data.groups, [{ groupId: 'g-1', groupName: 'Eng', groupType: undefined, membersCount: undefined, networkId: undefined, thumbnailId: undefined }]);
      assert.equal(ack.data.cursor, 'c1');
      assert.deepEqual(calls[0].data, { query: 'eng', limit: 20, cursor: '' });
    },
  },
  {
    key: 'Groups.list-group-participants',
    params: { groupId: 'g-1' },
    rpc: { 'group:searchGroupMembers': ok({ searchResult: [{ id: 'u-1' }], hasMore: false, cursor: '' }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.participants.length, 1);
      assert.equal(calls[0].data.groupId, 'g-1');
    },
  },
  {
    key: 'Groups.discover-groups',
    params: {},
    rpc: {
      'group:discoverGroups': ok({
        searchResult: [
          { groupId: 'g-1', joined: '0001-01-01T00:00:00Z' },
          { groupId: 'g-2', joined: '2026-01-01T00:00:00Z' },
        ],
      }),
    },
    expect: ({ ack }) => {
      // The backend ships a ZERO date for a non-member, which is truthy as a
      // string — the flag has to be computed, not passed through.
      assert.equal(ack.data.groups[0].joined, false);
      assert.equal(ack.data.groups[1].joined, true);
    },
  },
  {
    key: 'Groups.join-group',
    params: { groupId: 'g-1' },
    rpc: { 'group:joinGroup': ok({}) },
    expect: ({ calls }) => assert.deepEqual(calls[0].data, { groupId: 'g-1' }),
  },

  // --- Profile -------------------------------------------------------------
  {
    key: 'Profile.get-user-credentials',
    params: { userId: 'u-2' },
    rpc: {
      'verus:listAttestationBlocksForUser': ok({
        claims: {
          a: { attestationType: 'credential', status: 'Verified And Persisted' },
          b: { attestationType: 'credential', status: 'Revoked' },
          c: { attestationType: 'other' },
        },
      }),
    },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { targetUser: 'u-2' });
      // A revoked credential is visible to its owner only, and u-2 is not us.
      assert.equal(ack.data.credentials.length, 1);
    },
  },
  {
    key: 'Profile.get-user-badges',
    params: { userId: 'u-2' },
    rpc: { 'user:listBadgesAssignedToUser': ok({ badges: [{ badgeId: 'b-1' }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.badges.length, 1);
      assert.deepEqual(calls[0].data, { targetUser: 'u-2', networkId: 'all' });
    },
  },

  // --- Cbac ----------------------------------------------------------------
  {
    key: 'Cbac.list-policies',
    params: { networkId: 'roomful', targetType: 'room', targetId: 'r-1' },
    rpc: { 'cbac:listPolicies': ok({ policies: [{ policyId: 'pol-1' }] }) },
    expect: ({ ack }) => assert.equal(ack.data.policies[0].policyId, 'pol-1'),
  },
  {
    key: 'Cbac.create-policy',
    params: { networkId: 'roomful', targetType: 'room', targetId: 'r-1', badgeIds: ['b-1'], badgeMatchMode: 'any', grantedPermission: 'view' },
    rpc: { 'cbac:createPolicy': ok({ policy: { policyId: 'pol-2' } }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.policy.policyId, 'pol-2');
      assert.deepEqual(calls[0].data.badgeIds, ['b-1']);
    },
  },
  {
    key: 'Cbac.delete-policy',
    params: { policyId: 'pol-1', networkId: 'roomful', targetType: 'room', targetId: 'r-1' },
    rpc: { 'cbac:deletePolicy': ok({}) },
    expect: ({ calls }) => assert.equal(calls[0].data.policyId, 'pol-1'),
  },
  {
    key: 'Cbac.list-badges',
    params: {},
    rpc: { 'user:listBadges': ok({ badges: [{ badgeId: 'b-1' }] }) },
    expect: ({ ack }) => assert.equal(ack.data.badges.length, 1),
  },
  {
    key: 'Cbac.search-users-by-badge-id',
    params: { badgeId: 'b-1' },
    rpc: { 'social:searchUsersByBadgeId': ok({ users: [{ id: 'u-1' }], total: 42 }) },
    expect: ({ ack }) => {
      // `total` is the full match count, not the page size.
      assert.equal(ack.data.total, 42);
      assert.equal(ack.data.users.length, 1);
    },
  },

  // --- Community -----------------------------------------------------------
  {
    key: 'Community.search-communities',
    params: { query: 'art' },
    rpc: { 'community:searchOpenCommunities': ok({ communities: [{ communityId: 'c-1' }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.communities.length, 1);
      assert.deepEqual(calls[0].data, { query: 'art', limit: 10, afterCommunityId: '' });
    },
  },
  {
    key: 'Community.search-my-communities',
    name: 'all is the joined slice, nameless memberships dropped, each with its entity tag',
    params: { filter: 'all', query: 'mak' },
    rpc: { 'community:searchCommunities': ok({
      communities: [{ communityId: 'c-1', communityTitle: 'Makers | Lab' }, { communityId: 'c-sys', communityTitle: ' ' }],
      nextCursor: 'n-1',
    }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { query: 'mak', filter: 'joined', cursor: '', limit: 10 });
      assert.deepEqual(ack.data, {
        communities: [{ communityId: 'c-1', communityTitle: 'Makers | Lab', tag: '@[community:c-1|Makers Lab]' }],
        nextCursor: 'n-1',
      });
    },
  },
  {
    key: 'Community.search-my-communities',
    name: 'pinned is the pinned slice and passes the cursor through',
    params: { filter: 'pinned', cursor: 'n-1', size: 3 },
    rpc: { 'community:searchCommunities': ok({ communities: [] }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { query: '', filter: 'pinned', cursor: 'n-1', limit: 3 });
      assert.deepEqual(ack.data, { communities: [], nextCursor: '' });
    },
  },
  {
    key: 'Community.search-my-communities',
    name: 'invites are the pending Community requests of this network, the cursor is the next offset',
    params: { filter: 'invites', cursor: '2', size: 2 },
    rpc: { 'request:listRequests': ok({ requests: [
      { id: 'q-1', type: 'Community', status: 'pending', networkId: 'roomful', initiatorUserId: 'u-2', created: 7,
        data: { communityId: 'c-9', communityTitle: 'Garden' } },
      { id: 'q-2', type: 'Community', status: 'pending', networkId: 'elsewhere', data: { communityId: 'c-8', communityTitle: 'Other' } },
    ] }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { type: 'Community', offset: 2, size: 2 });
      assert.deepEqual(ack.data.communities, [{
        communityId: 'c-9', communityTitle: 'Garden', thumbnailId: '', networkId: 'roomful',
        invitation: { invitationId: 'q-1', initiatorUserId: 'u-2', role: 'Participant', message: '', invitedAt: 7 },
        tag: '@[community:c-9|Garden]',
      }]);
      assert.equal(ack.data.nextCursor, '4');
    },
  },
  {
    key: 'Community.search-my-communities',
    name: 'an unknown filter is refused before any RPC',
    params: { filter: 'favourite' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'Community.get-community-info',
    params: { communityId: 'c-1' },
    rpc: { 'community:getInfoAndSubscribe': ok({ community: { communityId: 'c-1' } }) },
    expect: ({ ack }) => assert.equal(ack.data.community.communityId, 'c-1'),
  },
  {
    key: 'Community.get-channels',
    params: { communityId: 'c-1' },
    rpc: { 'community:searchCommunityChannels': ok({ channels: [{ channelId: 'ch-1' }] }) },
    expect: ({ ack }) => {
      // Sub-channels are addressed as (root, sub); a caller that kept only
      // `channelId` could not reconstruct the root.
      assert.equal(ack.data.channels[0].rootChannelId, 'ch-1');
    },
  },
  {
    key: 'Community.get-sub-channels',
    params: { channelId: 'ch-1' },
    rpc: { 'channel:listSubChannels': ok({ subChannels: [
      { channelId: 'ch-1', subChannelId: 's-1', title: 'Issues', parentSubChannelPath: '' },
      { channelId: 'ch-1', subChannelId: 's-2', title: 'Issue 12', parentSubChannelPath: 's-1' },
    ] }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { channelId: 'ch-1', parentSubChannelId: '', fetchNested: true }, 'every level in one call');
      assert.equal(ack.data.rootChannelId, 'ch-1');
      assert.deepEqual(
        ack.data.subChannels.map((s) => [s.rootChannelId, s.subChannelId, s.parentSubChannelPath]),
        [['ch-1', 's-1', ''], ['ch-1', 's-2', 's-1']],
      );
    },
  },
  {
    key: 'Community.create-post',
    name: 'publishes in a sub-channel what the post editor sends, and answers where the post is',
    params: { communityId: 'c-1', channelId: 'ch-1', subChannelId: 's-1', title: 'Issue 12', body: '# Hello', resourceIds: ['r-1', 'r-2'] },
    rpc: { 'community:getChannelInfoAndSubscribe': communityChannel(), 'channel:createMessage': ok({ message: { messageId: 'm-1', created: 't' } }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls.map((c) => c.ns), ['community:getChannelInfoAndSubscribe', 'channel:createMessage']);
      assert.deepEqual(calls[0].data, { communityId: 'c-1', channelId: 'ch-1' });
      assert.deepEqual(calls[1].data, {
        channelId: 'ch-1', subChannelId: 's-1', messageTitle: 'Issue 12', messageBody: '# Hello', messageType: 0, attachmentIds: ['r-1', 'r-2'],
      });
      assert.deepEqual(ack.data, { communityId: 'c-1', rootChannelId: 'ch-1', subChannelId: 's-1', messageId: 'm-1', createdAt: 't' });
    },
  },
  {
    key: 'Community.create-post',
    name: 'needs only a title: the root channel, no text and no files',
    params: { communityId: 'c-1', channelId: 'ch-1', title: 'Issue 12' },
    rpc: { 'community:getChannelInfoAndSubscribe': communityChannel(), 'channel:createMessage': ok({ message: { messageId: 'm-1', created: 't' } }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[1].data, {
        channelId: 'ch-1', subChannelId: '', messageTitle: 'Issue 12', messageBody: '', messageType: 0, attachmentIds: [],
      });
      assert.deepEqual(ack.data, { communityId: 'c-1', rootChannelId: 'ch-1', messageId: 'm-1', createdAt: 't' });
    },
  },
  {
    // channel:createMessage writes into any channel the user may write to, chats included.
    key: 'Community.create-post',
    name: 'a chat is refused, so community:write never writes into one',
    params: { communityId: 'c-1', channelId: 'ch-1', title: 'Issue 12' },
    rpc: { 'community:getChannelInfoAndSubscribe': communityChannel({ sourceString: 'group:roomful:g-1' }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 1, 'nothing is written');
    },
  },
  {
    key: 'Community.create-post',
    name: 'a channel of another community is refused',
    params: { communityId: 'c-1', channelId: 'ch-1', title: 'Issue 12' },
    rpc: { 'community:getChannelInfoAndSubscribe': communityChannel({ sourceString: 'communityChannel:roomful:c-2:ch-1' }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 1, 'nothing is written');
    },
  },
  {
    key: 'Community.create-post',
    name: 'someone who has not joined is refused, as in the app',
    params: { communityId: 'c-1', channelId: 'ch-1', title: 'Issue 12' },
    rpc: { 'community:getChannelInfoAndSubscribe': communityChannel({ communityRole: '' }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.NO_PERMISSIONS);
      assert.equal(calls.length, 1, 'nothing is written');
    },
  },
  {
    key: 'Community.create-post',
    name: 'a blank title is refused before the socket',
    params: { communityId: 'c-1', channelId: 'ch-1', title: '  ' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'Community.create-post',
    name: 'the server\'s refusal keeps its code, and the post is sent once',
    params: { communityId: 'c-1', channelId: 'ch-1', title: 'Issue 12', resourceIds: ['elsewhere'] },
    rpc: {
      'community:getChannelInfoAndSubscribe': communityChannel(),
      'channel:createMessage': { error: { status: true, code: 801, message: 'Resource not found' } },
    },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.RESOURCE_NOT_FOUND);
      assert.equal(calls.filter((c) => c.ns === 'channel:createMessage').length, 1);
    },
  },
  {
    key: 'Community.get-posts',
    params: { channelId: 'ch-1', communityId: 'c-1' },
    rpc: { 'channel:listMessagesWithEngagement': messages([{ messageId: 'm-2', threadChannelId: 't-2', threadMessageCount: 3 }, { messageId: 'm-1' }]) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.rootChannelId, 'ch-1');
      assert.equal(ack.data.communityId, 'c-1');
      assert.equal(calls[0].data.limit, 10);
      assert.deepEqual(ack.data.messages.map((m) => m.commentCount), [3, 0], 'the server sends no count before the first comment');
      assert.equal(ack.data.messages[0].threadChannelId, 't-2', 'the server\'s own fields stay');
      assert.equal(ack.data.hasMore, false);
    },
  },
  {
    key: 'Community.get-posts',
    name: 'goes back to older posts from the last one the caller has, in a sub-channel too',
    params: { channelId: 'ch-1', subChannelId: 's-1', limit: 500, beforeMessageId: 'm-5', afterMessageId: 'm-1' },
    rpc: { 'channel:listMessagesWithEngagement': messages([{ messageId: 'm-4' }], { hasPrevious: true }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { channelId: 'ch-1', subChannelId: 's-1', limit: 100, messageId: 'm-5', direction: 'before' });
      assert.equal(ack.data.hasMore, true);
    },
  },
  {
    key: 'Community.get-posts',
    name: 'afterMessageId still loads newer posts, and hasMore is then about those',
    params: { channelId: 'ch-1', afterMessageId: 'm-1' },
    rpc: { 'channel:listMessagesWithEngagement': messages([{ messageId: 'm-2' }], { hasNext: true }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { channelId: 'ch-1', subChannelId: '', limit: 10, afterMessageId: 'm-1' });
      assert.equal(ack.data.hasMore, true);
    },
  },
  {
    // How comments are read with 2.17 and older: by the id of their own channel.
    key: 'Community.get-posts',
    name: 'the comments of a post are listed by their own channel',
    params: { channelId: 't-1' },
    rpc: { 'channel:listMessagesWithEngagement': messages([{ messageId: 'x-1', messageBody: 'Nice' }], { channelSource: COMMENTS_SOURCE }) },
    expect: ({ ack }) => assert.equal(ack.data.messages[0].messageBody, 'Nice'),
  },
  ...['direct:u-1:u-2', 'group:roomful:g-1', 'communityAdmin:roomful:c-1', undefined].map((channelSource) => ({
    key: 'Community.get-posts',
    name: `answers for community channels only, not for ${channelSource?.split(':')[0] ?? 'a channel without a source'}`,
    params: { channelId: 'ch-9' },
    rpc: { 'channel:listMessagesWithEngagement': ok({ messages: [{ messageId: 'm-1', messageBody: 'hello' }], channelSource }) },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(ack.data, undefined);
    },
  })),
  {
    key: 'Community.get-post',
    params: { channelId: 'ch-1', postId: 'm-1' },
    rpc: { 'channel:listMessagesWithEngagement': messages([{ messageId: 'm-1', messageTitle: 'Issue 12', threadMessageCount: 2 }]) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { channelId: 'ch-1', messageId: 'm-1', direction: 'single', limit: 1 });
      assert.deepEqual(ack.data, { post: { messageId: 'm-1', messageTitle: 'Issue 12', threadMessageCount: 2, commentCount: 2 } });
    },
  },
  {
    // The server answers for an empty channel before it looks for the message.
    key: 'Community.get-post',
    name: 'an unknown post has one code, whether the channel has posts or none at all',
    params: { channelId: 'ch-1', postId: 'm-9' },
    rpc: { 'channel:listMessagesWithEngagement': messages([]) },
    expect: ({ ack }) => assert.equal(ack.error.code, ERROR_CODES.MESSAGE_NOT_FOUND),
  },
  {
    key: 'Community.get-post',
    name: 'answers for community channels only',
    params: { channelId: 'ch-9', postId: 'm-1' },
    rpc: { 'channel:listMessagesWithEngagement': messages([{ messageId: 'm-1', messageBody: 'hello' }], { channelSource: 'direct:u-1:u-2' }) },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(ack.data, undefined);
    },
  },
  {
    key: 'Community.get-post',
    name: 'a blank post id is refused before the socket',
    params: { channelId: 'ch-1', postId: ' ' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'Community.get-comments',
    name: 'lists oldest first what the server sends newest first',
    params: { channelId: 'ch-1', postId: 'm-1' },
    rpc: {
      ...COMMENTS_CHANNEL,
      'channel:listMessagesWithEngagement': messages(
        [{ messageId: 'x-2', messageBody: 'Second' }, { messageId: 'x-1', messageBody: 'First' }],
        { channelSource: COMMENTS_SOURCE, hasNext: true, total: 7 },
      ),
    },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls.map((c) => [c.ns, c.data]), [
        ['channel:getThreadChannelForMessage', { channelId: 'ch-1', messageId: 'm-1' }],
        ['channel:listMessagesWithEngagement', { channelId: 't-1', messageId: '', direction: 'after', limit: 20 }],
      ]);
      assert.deepEqual(ack.data, {
        comments: [
          { messageId: 'x-1', messageBody: 'First', commentId: 'x-1' },
          { messageId: 'x-2', messageBody: 'Second', commentId: 'x-2' },
        ],
        commentCount: 7,
        hasMore: true,
      });
    },
  },
  {
    key: 'Community.get-comments',
    name: 'the next page starts after the last comment, and a page has at most 100',
    params: { channelId: 'ch-1', postId: 'm-1', afterCommentId: 'x-2', limit: 500 },
    rpc: { ...COMMENTS_CHANNEL, 'channel:listMessagesWithEngagement': messages([], { channelSource: COMMENTS_SOURCE, total: 2 }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[1].data, { channelId: 't-1', messageId: 'x-2', direction: 'after', limit: 100 });
      assert.deepEqual(ack.data, { comments: [], commentCount: 2, hasMore: false });
    },
  },
  {
    key: 'Community.get-comments',
    name: 'a post nobody has commented on has an empty list',
    params: { channelId: 'ch-1', postId: 'm-1' },
    rpc: { ...COMMENTS_CHANNEL, 'channel:listMessagesWithEngagement': messages(null, { channelSource: COMMENTS_SOURCE }) },
    expect: ({ ack }) => assert.deepEqual(ack.data, { comments: [], commentCount: 0, hasMore: false }),
  },
  {
    key: 'Community.get-comments',
    name: 'the replies below a post on a user\'s own page are not a community\'s comments',
    params: { channelId: 'ch-9', postId: 'm-1' },
    rpc: {
      'channel:getThreadChannelForMessage': ok({ channel: { channelId: 't-9', sourceString: 'userPostThread:u-1:ch-9:m-1' } }),
      'channel:listMessagesWithEngagement': messages([{ messageId: 'x-1' }], { channelSource: 'userPostThread:u-1:ch-9:m-1' }),
    },
    expect: ({ ack }) => assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS),
  },
  {
    key: 'Community.get-comments',
    name: 'the server\'s refusal keeps its code: a chat, an unknown post, no access',
    params: { channelId: 'ch-9', postId: 'm-1' },
    rpc: { 'channel:getThreadChannelForMessage': { error: { status: true, code: 17002, message: 'Invalid textchat source' } } },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, 17002);
      assert.ok(calls.every((c) => c.ns === 'channel:getThreadChannelForMessage'), 'nothing is listed');
    },
  },
  {
    key: 'Community.create-comment',
    name: 'adds the first comment of a post, in a channel where only admins post, and answers its id',
    params: { communityId: 'c-1', channelId: 'ch-1', postId: 'm-1', body: 'Well written!' },
    rpc: {
      ...COMMENTS_CHANNEL,
      'community:getChannelInfoAndSubscribe': communityChannel({ writePolicy: 'Admin' }),
      'channel:listMessagesWithEngagement': messages([{ messageId: 'm-1' }]),
      'channel:createMessage': ok({ message: { messageId: 'x-1', created: 't' } }),
    },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls.map((c) => [c.ns, c.data]), [
        ['community:getChannelInfoAndSubscribe', { communityId: 'c-1', channelId: 'ch-1' }],
        ['channel:listMessagesWithEngagement', { channelId: 'ch-1', messageId: 'm-1', direction: 'single', limit: 1 }],
        ['channel:getThreadChannelForMessage', { channelId: 'ch-1', messageId: 'm-1' }],
        ['channel:createMessage', { channelId: 't-1', messageBody: 'Well written!', messageType: 0, replyMessageId: '' }],
      ]);
      assert.deepEqual(ack.data, { commentId: 'x-1', createdAt: 't' });
    },
  },
  {
    key: 'Community.create-comment',
    name: 'answers another comment',
    params: { communityId: 'c-1', channelId: 'ch-1', postId: 'm-1', body: 'Thanks!', replyToCommentId: 'x-1' },
    rpc: {
      ...COMMENTS_CHANNEL,
      'community:getChannelInfoAndSubscribe': communityChannel(),
      'channel:listMessagesWithEngagement': messages([{ messageId: 'm-1' }]),
      'channel:createMessage': ok({ message: { messageId: 'x-2', created: 't' } }),
    },
    expect: ({ calls }) => assert.equal(calls.at(-1).data.replyMessageId, 'x-1'),
  },
  ...[
    ['someone who has not joined', { communityRole: '' }, {}, ERROR_CODES.NO_PERMISSIONS],
    ['a channel of another community', { sourceString: 'communityChannel:roomful:c-2:ch-1' }, {}, ERROR_CODES.INVALID_PARAMS],
    ['a post that a moderator has blocked', {}, { isBlocked: true }, ERROR_CODES.NO_PERMISSIONS],
  ].map(([who, channel, post, code]) => ({
    key: 'Community.create-comment',
    name: `refuses ${who}`,
    params: { communityId: 'c-1', channelId: 'ch-1', postId: 'm-1', body: 'Hello' },
    rpc: {
      ...COMMENTS_CHANNEL,
      'community:getChannelInfoAndSubscribe': communityChannel(channel),
      'channel:listMessagesWithEngagement': messages([{ messageId: 'm-1', ...post }]),
      'channel:createMessage': ok({ message: { messageId: 'x-1', created: 't' } }),
    },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, code);
      assert.ok(calls.every((c) => !['channel:getThreadChannelForMessage', 'channel:createMessage'].includes(c.ns)), 'nothing is written');
    },
  })),
  {
    key: 'Community.create-comment',
    name: 'an unknown post keeps the server\'s code, and nothing is written',
    params: { communityId: 'c-1', channelId: 'ch-1', postId: 'm-9', body: 'Hello' },
    rpc: {
      'community:getChannelInfoAndSubscribe': communityChannel(),
      'channel:listMessagesWithEngagement': { error: { status: true, code: 11007, message: 'Item not found' } },
    },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.MESSAGE_NOT_FOUND);
      assert.equal(calls.at(-1).ns, 'channel:listMessagesWithEngagement');
    },
  },
  {
    key: 'Community.create-comment',
    name: 'a blank text is refused before the socket',
    params: { communityId: 'c-1', channelId: 'ch-1', postId: 'm-1', body: ' \n' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },

  // --- Events --------------------------------------------------------------
  {
    key: 'Events.list-events',
    params: { range: 'month', startDate: '2026-06-15T00:00:00.000Z' },
    rpc: {
      'meeting:listMeetingOccurrences': ok({
        meetings: [
          { meetingId: 'm-2', startDate: '2026-06-20T10:00:00Z', subject: 'Later', color: { r: 1, g: 0, b: 0, a: 1 } },
          { meetingId: 'm-1', startDate: '2026-06-02T10:00:00Z', subject: 'Earlier' },
        ],
      }),
    },
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data.events.map((e) => e.title), ['Earlier', 'Later'], 'earliest first');
      assert.equal(ack.data.events[1].color, '#ff0000', 'rgba floats in, hex out');
      assert.equal(ack.data.events[0].id, 'm-1_2026-06-02T10:00:00Z');
      // The window is the anchor's whole LOCAL month, not its day — computed
      // in the caller's timezone exactly as the calendar app computes it, so
      // the ISO instants depend on where the caller is.
      const expected = computeDateRange(new Date('2026-06-15T00:00:00.000Z'), 'month');
      assert.equal(calls[0].data.startDate, expected.start.toISOString());
      assert.equal(calls[0].data.endDate, expected.end.toISOString());
      assert.equal(expected.start.getDate(), 1);
      assert.equal(expected.start.getMonth(), 5, 'June, locally');
    },
  },
  {
    // The param this package adds (scripts/extensions.js): an EXPLICIT window,
    // used verbatim. The manifest's named ranges cannot express "the next
    // three weeks", and a server agent is asked for exactly that.
    key: 'Events.list-events',
    name: 'Events.list-events (explicit window)',
    params: { startDate: '2026-06-15T00:00:00.000Z', endDate: '2026-07-06T00:00:00.000Z' },
    rpc: { 'meeting:listMeetingOccurrences': ok({ meetings: [] }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data.events, []);
      assert.equal(calls[0].data.startDate, '2026-06-15T00:00:00.000Z');
      assert.equal(calls[0].data.endDate, '2026-07-06T00:00:00.000Z');
    },
  },
  {
    key: 'Events.list-events',
    name: 'Events.list-events (a backwards window is refused)',
    params: { startDate: '2026-07-06T00:00:00.000Z', endDate: '2026-06-15T00:00:00.000Z' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, 400);
      assert.equal(calls.length, 0, 'nothing impossible reaches the socket');
    },
  },
  {
    key: 'Events.create-meeting',
    params: { title: 'Standup', type: 'room', roomId: 'r-1', startDate: '2026-07-01T09:00:00.000Z' },
    rpc: { 'meeting:createMeeting': ok({ meeting: { meetingId: 'm-9' } }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.meetingId, 'm-9');
      assert.equal(ack.data.recurring, false);
      assert.deepEqual(calls[0].data.sourceIds, ['r-1']);
      assert.deepEqual(calls[0].data.color, { r: 0x42 / 255, g: 0x99 / 255, b: 0xf5 / 255, a: 1 });
      assert.equal(calls[0].data.endDate, '2026-07-01T10:00:00.000Z', 'an hour, when no end was given');
    },
  },
  {
    key: 'Events.create-meeting',
    name: 'a weekly meeting is a SERIES, a different RPC',
    params: { title: 'Weekly', type: 'group', groupId: 'g-1', recurringWeekly: true, startDate: '2026-07-01T09:00:00.000Z', endDate: '2026-07-01T10:00:00.000Z' },
    rpc: { 'meeting:createMeetingSeries': ok({ meeting: { meetingId: 's-1' } }) },
    expect: ({ ack, calls }) => {
      assert.equal(calls[0].ns, 'meeting:createMeetingSeries');
      assert.equal(calls[0].data.rrule, 'FREQ=WEEKLY;INTERVAL=1');
      assert.equal(calls[0].data.duration, 3600);
      assert.equal(ack.data.recurring, true);
    },
  },
  {
    key: 'Events.create-meeting',
    name: 'a multi-person direct meeting is refused, not silently turned into a group',
    params: { title: 'Chat', type: 'direct', participants: ['u-1', 'u-2'] },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.UNSUPPORTED);
      assert.equal(calls.length, 0, 'nothing was created');
    },
  },
  {
    key: 'Events.edit-meeting',
    params: { meetingId: 'm-1', title: 'Renamed' },
    rpc: {
      'meeting:getMeeting': ok({ meeting: { meetingId: 'm-1', subject: 'Old', description: 'keep me', sourceType: 'room', color: { r: 0, g: 0, b: 0, a: 1 }, startDate: '2026-07-01T09:00:00Z', endDate: '2026-07-01T10:00:00Z', participantIds: ['u-1'] } }),
      'meeting:updateMeeting': ok({ meeting: { meetingId: 'm-1', subject: 'Renamed' } }),
    },
    expect: ({ ack, calls }) => {
      const update = calls.find((c) => c.ns === 'meeting:updateMeeting');
      // updateMeeting REPLACES: every field not given must be sent back as it
      // was, or the edit blanks it.
      assert.equal(update.data.subject, 'Renamed');
      assert.equal(update.data.description, 'keep me');
      assert.deepEqual(update.data.invitedUserIds, ['u-1']);
      assert.equal(ack.data.meeting.subject, 'Renamed');
    },
  },

  // --- TextChat ------------------------------------------------------------
  {
    key: 'TextChat.get-channel-history',
    params: { channelId: 'ch-1' },
    rpc: {
      'channel:listMessages': ok({
        messages: [
          { messageId: 'm-1', channelId: 'ch-1', authorId: 'user-1', messageBody: 'hi', created: 't' },
          { messageId: 'm-2', channelId: 'ch-1', authorId: 'u-2', messageBody: 'CIPHER', encryptionEpoch: 3 },
          { messageId: 'm-3', channelId: 'ch-1', authorId: 'u-2', isDeleted: true },
        ],
        hasPrevious: true,
      }),
    },
    expect: ({ ack }) => {
      assert.equal(ack.data.messages[0].role, 'assistant', 'our own message');
      assert.equal(ack.data.messages[1].encrypted, true, 'said, not handed back as noise');
      assert.equal(ack.data.messages[2].body, '[deleted]');
      assert.equal(ack.data.hasPrevious, true);
    },
  },
  {
    key: 'TextChat.send-message',
    params: { text: 'hello', userId: 'u-2' },
    rpc: {
      'channel:getDirectChannel': ok({ channel: { channelId: 'ch-9' } }),
      'channel:createMessage': ok({ message: { messageId: 'm-1', created: 't' } }),
    },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.channelId, 'ch-9');
      const sent = calls.find((c) => c.ns === 'channel:createMessage');
      assert.equal(sent.data.messageBody, 'hello', 'plain text when there is nothing else to carry');
      assert.equal(sent.data.messageType, 0);
    },
  },
  {
    key: 'TextChat.send-message',
    name: 'a flat button is promoted and warned about; customParams are filtered',
    params: {
      text: 'pick one',
      channelId: 'ch-1',
      buttons: [{ text: 'Open', applicationId: 'rooms', action: 'open' }],
      customParams: { 'open-thread': true, runId: 'forged' },
    },
    rpc: { 'channel:createMessage': ok({ message: { messageId: 'm-1' } }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.buttonWarnings.length, 1);
      const sent = calls[0];
      assert.deepEqual(sent.data.customParams, { 'open-thread': true }, 'runId is server-injected and never a caller\'s');
      const body = JSON.parse(sent.data.messageBody);
      assert.deepEqual(body.buttons[0].intent, { applicationId: 'rooms', action: 'open', params: {} });
    },
  },
  {
    key: 'TextChat.message-owner',
    params: { userId: 'u-1', agentId: 'agent-7', text: 'done' },
    rpc: {
      'channel:getChannelBySource': ok({ channel: { channelId: 'ch-agent' } }),
      'channel:createMessage': ok({ message: { messageId: 'm-1' } }),
    },
    expect: ({ calls }) => {
      assert.deepEqual(calls[0].data, { channelSource: 'userAIAgent:u-1:agent-7' });
      const body = JSON.parse(calls[1].data.messageBody);
      // Both sides ride the owner's socket, so authorId cannot tell an
      // agent message from its owner's — this is what can.
      assert.deepEqual(body.meta.sender, { agentId: 'agent-7' });
    },
  },

  // --- Resources -----------------------------------------------------------
  {
    key: 'Resources.get-page-url',
    params: { resourceId: 'res/1' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.url, 'https://valu.test/preview/res%2F1');
      assert.equal(calls.length, 0, 'a local function makes no call');
    },
  },
  {
    key: 'Resources.get-public-url',
    name: 'a public file answers its permanent URL, asked as nobody',
    params: { resourceId: ' res/1 ' },
    http: { '/metadata/res%2F1': { json: { data: { id: 'res/1', metadata: { contentType: 'image/png' } } } } },
    expect: ({ ack, fetch }) => {
      assert.deepEqual(ack.data, { url: 'https://api.valu.test/api/v0/resource/res%2F1' });
      assert.equal(fetch.puts[0].credentials, 'omit', 'the question is what a stranger may see');
      assert.equal(fetch.puts[0].headers, undefined, 'and carries no session');
    },
  },
  {
    key: 'Resources.get-public-url',
    name: 'thumbnailSize answers the picture\'s URL',
    params: { resourceId: 'res-1', thumbnailSize: 512 },
    http: { '/metadata/res-1': { json: { data: { id: 'res-1' } } } },
    expect: ({ ack }) => assert.equal(ack.data.url, 'https://api.valu.test/api/v0/resource/thumbnail/512/res-1'),
  },
  {
    key: 'Resources.get-public-url',
    name: 'a private file fails with 704 and names what to use',
    params: { resourceId: 'res-1' },
    http: { '/metadata/res-1': { json: { error: { status: true, code: 704, message: 'No permissions' } } } },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.NO_PERMISSIONS);
      assert.match(ack.error.message, /private/);
      assert.match(ack.error.message, /createShareLink/);
      assert.match(ack.error.message, /getFile/);
    },
  },
  {
    key: 'Resources.get-public-url',
    name: 'an unknown file keeps the server\'s 801',
    params: { resourceId: 'res-1' },
    http: { '/metadata/res-1': { json: { error: { status: true, code: 801, message: 'Resource not found' } } } },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.RESOURCE_NOT_FOUND);
      assert.equal(ack.error.message, 'Resource not found');
    },
  },
  {
    key: 'Resources.get-public-url',
    name: 'no answer from the server is not "private"',
    params: { resourceId: 'res-1' },
    http: { '/metadata/res-1': 'down' },
    expect: ({ ack }) => assert.equal(ack.error.code, ERROR_CODES.DISCONNECTED),
  },
  {
    key: 'Resources.get-file',
    name: 'answers the file itself, and no URL',
    params: { resourceId: ' res-1 ' },
    rpc: {
      'resource:getResourceUrl': ok({ url: 'https://storage.valu.test/res-1?Signature=s', encryptionVersion: '', encryptionEpoch: 0, encryptionEpk: '' }),
      'resource:get': ok({ resource: { id: 'res-1', title: 'Report', metadata: { fileName: 'report.pdf', contentType: 'application/pdf' } } }),
    },
    http: { 'storage.valu.test/res-1': { body: 'hello', type: 'application/pdf' } },
    expect: ({ ack, calls, fetch }) => {
      assert.deepEqual(calls.find((c) => c.ns === 'resource:getResourceUrl').data, { resourceId: 'res-1' });
      assert.ok(ack.data.file instanceof Blob);
      assert.equal(ack.data.name, 'report.pdf');
      assert.equal(ack.data.contentType, 'application/pdf');
      assert.equal(ack.data.size, 5);
      assert.equal(JSON.stringify(ack).includes('storage.valu.test'), false, 'the storage URL never leaves');
      assert.equal(fetch.puts[0].credentials, 'omit');
    },
  },
  {
    key: 'Resources.get-file',
    name: 'an encrypted file keeps what it takes to decrypt it',
    params: { resourceId: 'res-1' },
    rpc: {
      'resource:getResourceUrl': ok({ url: 'https://storage.valu.test/res-1', encryptionVersion: 'verus.v1', encryptionEpoch: 3, encryptionEpk: 'epk' }),
      'resource:get': { error: { status: true, code: 704, message: 'No permissions' } },
    },
    http: { 'storage.valu.test/res-1': { body: 'xx', type: '' } },
    expect: ({ ack }) => {
      const { file, ...rest } = ack.data;
      assert.equal(file.size, 2);
      assert.deepEqual(rest, { name: '', contentType: '', size: 2, encryptionVersion: 'verus.v1', encryptionEpoch: 3, encryptionEpk: 'epk' });
    },
  },
  {
    key: 'Resources.get-file',
    name: 'a file the user may not open fails with the server\'s code, and nothing is fetched',
    params: { resourceId: 'res-1' },
    rpc: {
      'resource:getResourceUrl': { error: { status: true, code: 803, message: 'Room is private' } },
      'resource:get': { error: { status: true, code: 803, message: 'Room is private' } },
    },
    expect: ({ ack, fetch }) => {
      assert.equal(ack.error.code, ERROR_CODES.ROOM_IS_PRIVATE);
      assert.equal(fetch.puts.length, 0);
    },
  },
  {
    key: 'Resources.get-file',
    name: 'a failed download says so without the storage URL',
    params: { resourceId: 'res-1' },
    rpc: {
      'resource:getResourceUrl': ok({ url: 'https://storage.valu.test/res-1?Signature=s' }),
      'resource:get': ok({ resource: { id: 'res-1' } }),
    },
    http: { 'storage.valu.test/res-1': { status: 403 } },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.DISCONNECTED);
      assert.equal(JSON.stringify(ack).includes('storage.valu.test'), false);
    },
  },
  {
    key: 'Resources.get-thumbnail',
    name: 'answers the picture itself, 256 when no size is given',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:getThumbnailUrl': ok({ url: 'https://storage.valu.test/t-256' }) },
    http: { 'storage.valu.test/t-256': { body: 'png', type: 'image/png' } },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { resourceId: 'res-1', thumbnailSize: 256 });
      const { file, ...rest } = ack.data;
      assert.ok(file instanceof Blob);
      assert.deepEqual(rest, { contentType: 'image/png', size: 3 });
    },
  },
  {
    key: 'Resources.get-thumbnail',
    name: 'a file with no thumbnail fails with 14001',
    params: { resourceId: 'res-1', thumbnailSize: 64 },
    rpc: { 'resource:getThumbnailUrl': { error: { status: true, code: 14001, message: 'Thumbnail not found' } } },
    expect: ({ ack }) => assert.equal(ack.error.code, ERROR_CODES.THUMBNAIL_NOT_FOUND),
  },
  {
    key: 'Resources.get-resource-url',
    name: 'a public file answers its Valu URL, not the storage one',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:getResourceUrl': ok({ url: 'https://storage.valu.test/res-1?Signature=s' }) },
    http: { '/metadata/res-1': { json: { data: { id: 'res-1' } } } },
    expect: ({ ack }) => assert.deepEqual(ack.data, { url: 'https://api.valu.test/api/v0/resource/res-1' }),
  },
  {
    key: 'Resources.get-thumbnail-url',
    name: 'a public file\'s thumbnail answers its Valu URL, not the storage one',
    params: { resourceId: 'res-1', thumbnailSize: 512 },
    rpc: { 'resource:getThumbnailUrl': ok({ url: 'https://storage.valu.test/t-512' }) },
    http: { '/metadata/res-1': { json: { data: { id: 'res-1' } } } },
    expect: ({ ack }) => assert.equal(ack.data.url, 'https://api.valu.test/api/v0/resource/thumbnail/512/res-1'),
  },
  {
    key: 'Resources.create-share-link',
    name: 'a public file needs no token: its plain URL, and nothing is created',
    params: { resourceId: 'res-1' },
    rpc: {},
    http: { '/metadata/res-1': { json: { data: { id: 'res-1' } } } },
    expect: ({ ack, calls }) => {
      assert.equal(calls.length, 0);
      assert.deepEqual(ack.data, {
        url: 'https://api.valu.test/api/v0/resource/res-1', shareToken: null, resourceId: 'res-1', createdBy: null, created: null, expires: null,
      });
    },
  },
  {
    key: 'Resources.create-share-link',
    name: 'a picture is linked through the proxy, which never shows a storage URL',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:createShareToken': ok({ token: { shareToken: 't-1', resourceId: 'res-1' } }) },
    http: {
      '/metadata/res-1?shareToken=t-1': { json: { data: { id: 'res-1', metadata: { contentType: 'image/png' } } } },
      '/metadata/res-1': { json: { error: { status: true, code: 704, message: 'No permissions' } } },
    },
    expect: ({ ack }) => assert.equal(ack.data.url, 'https://api.valu.test/api/v0/resource/proxy/res-1?shareToken=t-1'),
  },
  ...['video/mp4', 'audio/mpeg', 'text/html', 'image/svg+xml', 'roomful#url'].map((contentType) => ({
    key: 'Resources.create-share-link',
    name: `${contentType} keeps the redirecting link`,
    params: { resourceId: 'res-1' },
    rpc: { 'resource:createShareToken': ok({ token: { shareToken: 't-1', resourceId: 'res-1' } }) },
    http: {
      '/metadata/res-1?shareToken=t-1': { json: { data: { id: 'res-1', metadata: { contentType } } } },
      '/metadata/res-1': { json: { error: { status: true, code: 704, message: 'No permissions' } } },
    },
    expect: ({ ack }) => assert.equal(ack.data.url, 'https://api.valu.test/api/v0/resource/res-1?shareToken=t-1'),
  })),
  {
    key: 'Resources.list-share-links',
    name: 'links a picture through the proxy, its type read with a token that still works',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:listShareTokens': ok({ tokens: [
      { shareToken: 'old', resourceId: 'res-1', expires: '2020-01-01T00:00:00Z' },
      { shareToken: 'live', resourceId: 'res-1' },
    ] }) },
    http: { '/metadata/res-1?shareToken=live': { json: { data: { id: 'res-1', metadata: { contentType: 'image/png' } } } } },
    expect: ({ ack }) => assert.deepEqual(ack.data.links.map((l) => l.url), [
      'https://api.valu.test/api/v0/resource/proxy/res-1?shareToken=old',
      'https://api.valu.test/api/v0/resource/proxy/res-1?shareToken=live',
    ]),
  },
  {
    key: 'Resources.generate-public-url',
    params: { resourceId: 'res-1' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.url, 'https://valu.test/preview/res-1');
      assert.equal(calls.length, 0, 'a local function makes no call');
    },
  },
  {
    key: 'Resources.generate-best-view-url',
    params: { resourceId: 'res-1' },
    rpc: {},
    expect: ({ ack }) => assert.equal(ack.data.url, 'https://valu.test/resource/res-1'),
  },
  {
    key: 'Resources.generate-direct-public-url',
    params: { resourceId: 'res/1' },
    rpc: {},
    expect: ({ ack }) => assert.equal(ack.data.url, 'https://api.valu.test/api/v0/resource/res%2F1', 'the id is escaped'),
  },
  {
    key: 'Resources.create-share-link',
    name: 'asks resource:createShareToken and answers the URL to hand out',
    params: { resourceId: ' res/1 ', expires: '2027-01-31T00:00:00Z' },
    rpc: { 'resource:createShareToken': ok({ token: {
      shareToken: 'tok/en+1', resourceId: 'res/1', createdBy: 'u-1',
      created: '2026-12-08T10:00:00Z', expires: '2027-01-31T00:00:00Z',
    } }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { resourceId: 'res/1', expires: '2027-01-31T00:00:00.000Z' });
      assert.deepEqual(ack.data, {
        url: 'https://api.valu.test/api/v0/resource/res%2F1?shareToken=tok%2Fen%2B1',
        shareToken: 'tok/en+1',
        resourceId: 'res/1',
        createdBy: 'u-1',
        created: '2026-12-08T10:00:00.000Z',
        expires: '2027-01-31T00:00:00.000Z',
      });
    },
  },
  {
    key: 'Resources.create-share-link',
    name: 'no expires sends none, and the zero time comes back as null',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:createShareToken': ok({ token: {
      shareToken: 't-1', resourceId: 'res-1', createdBy: 'u-1', created: '2026-12-08T10:00:00Z', expires: '0001-01-01T00:00:00Z',
    } }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { resourceId: 'res-1' });
      assert.equal(ack.data.expires, null);
    },
  },
  {
    key: 'Resources.create-share-link',
    name: 'an expires that is no date is refused before the socket',
    params: { resourceId: 'res-1', expires: 'next week' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'Resources.list-share-links',
    name: 'answers each token of the file as the link it opens',
    params: { resourceId: ' res/1 ' },
    rpc: { 'resource:listShareTokens': ok({ tokens: [
      { shareToken: 'tok/1', resourceId: 'res/1', createdBy: 'u-1', created: '2026-12-08T10:00:00Z', expires: '0001-01-01T00:00:00Z' },
      { shareToken: 'tok-2', resourceId: 'res/1', createdBy: 'u-2', created: '2026-12-09T10:00:00Z', expires: '2027-01-31T00:00:00Z' },
    ] }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { resourceId: 'res/1' });
      assert.deepEqual(ack.data, { links: [
        {
          url: 'https://api.valu.test/api/v0/resource/res%2F1?shareToken=tok%2F1',
          shareToken: 'tok/1', resourceId: 'res/1', createdBy: 'u-1', created: '2026-12-08T10:00:00.000Z', expires: null,
        },
        {
          url: 'https://api.valu.test/api/v0/resource/res%2F1?shareToken=tok-2',
          shareToken: 'tok-2', resourceId: 'res/1', createdBy: 'u-2', created: '2026-12-09T10:00:00.000Z', expires: '2027-01-31T00:00:00.000Z',
        },
      ] });
    },
  },
  {
    key: 'Resources.list-share-links',
    name: 'a file with no links answers an empty list',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:listShareTokens': ok({ tokens: [] }) },
    expect: ({ ack }) => assert.deepEqual(ack.data, { links: [] }),
  },
  {
    key: 'Resources.revoke-share-link',
    name: 'asks resource:revokeShareToken for that one token',
    params: { resourceId: ' res-1 ', shareToken: ' tok/1 ' },
    rpc: { 'resource:revokeShareToken': ok({}) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { resourceId: 'res-1', shareToken: 'tok/1' });
      assert.deepEqual(ack.data, {});
    },
  },
  {
    key: 'Resources.revoke-share-link',
    name: 'a blank token is refused before the socket',
    params: { resourceId: 'res-1', shareToken: ' ' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'Resources.revoke-share-link',
    name: 'a token the server does not know fails the call with its 11007',
    params: { resourceId: 'res-1', shareToken: 'gone' },
    rpc: { 'resource:revokeShareToken': { error: { status: true, code: 11007, message: 'Item not found' } } },
    expect: ({ ack }) => assert.equal(ack.error.code, 11007),
  },
  {
    key: 'Resources.get-thumbnail-url',
    name: 'asks the server, and answers its URL with the decryption metadata',
    params: { resourceId: ' res-1 ', thumbnailSize: 512 },
    rpc: { 'resource:getThumbnailUrl': ok({ url: 'https://cdn.valu.test/t/512/res-1', encryptionVersion: 'verus.v1', encryptionEpoch: 3, encryptionEpk: 'epk' }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { resourceId: 'res-1', thumbnailSize: 512 });
      assert.deepEqual(ack.data, { url: 'https://cdn.valu.test/t/512/res-1', encryptionVersion: 'verus.v1', encryptionEpoch: 3, encryptionEpk: 'epk' });
    },
  },
  {
    key: 'Resources.get-thumbnail-url',
    name: 'a file with no thumbnail fails the call with the server\'s 14001',
    params: { resourceId: 'doc-1' },
    rpc: { 'resource:getThumbnailUrl': { error: { status: true, code: 14001, message: 'Thumbnail not found' } } },
    expect: ({ ack, calls }) => {
      assert.equal(calls[0].data.thumbnailSize, 256);
      assert.equal(ack.error.code, ERROR_CODES.THUMBNAIL_NOT_FOUND);
      assert.equal(ack.error.message, 'Thumbnail not found');
    },
  },
  {
    key: 'Resources.get-thumbnail-url',
    name: 'no resourceId is refused before the socket',
    params: { resourceId: '  ' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'Resources.get-resource-url',
    name: 'asks the server, and answers its URL with the decryption metadata',
    params: { resourceId: ' res-1 ' },
    rpc: { 'resource:getResourceUrl': ok({ url: 'https://storage.valu.test/res-1?Signature=s', encryptionVersion: 'verus.v1', encryptionEpoch: 3, encryptionEpk: 'epk' }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls[0].data, { resourceId: 'res-1' });
      assert.deepEqual(ack.data, { url: 'https://storage.valu.test/res-1?Signature=s', encryptionVersion: 'verus.v1', encryptionEpoch: 3, encryptionEpk: 'epk' });
    },
  },
  {
    key: 'Resources.get-resource-url',
    name: 'a file in a room the user may not see fails the call with the server\'s 803',
    params: { resourceId: 'private-1' },
    rpc: { 'resource:getResourceUrl': { error: { status: true, code: 803, message: 'Room is private' } } },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.ROOM_IS_PRIVATE);
      assert.equal(ack.error.message, 'Room is private');
    },
  },
  {
    key: 'Resources.get-resource-url',
    name: 'no resourceId is refused before the socket',
    params: { resourceId: '  ' },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'Resources.list-bot-avatars',
    params: { limit: 5 },
    rpc: { 'resource:searchBelonging': ok({ resources: [{ id: 'av-1', title: 'Robot', tags: ['friendly'] }] }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data.avatars, [{ id: 'av-1', name: 'Robot', tags: ['friendly'] }]);
      assert.match(calls[0].data.belonging, /^directory:/);
      assert.equal(calls[0].data.limit, 5);
    },
  },

  // --- Http / Time (local) -------------------------------------------------
  {
    key: 'Http.ping',
    params: { url: 'https://example.test' },
    rpc: {},
    expect: ({ ack, fetch }) => {
      assert.equal(ack.data.up, true);
      assert.equal(fetch.puts[0].method, 'HEAD');
    },
  },
  {
    key: 'Http.get',
    params: { url: 'https://example.test/x' },
    rpc: {},
    expect: ({ ack, fetch }) => {
      assert.equal(ack.data.status, 200);
      assert.equal(fetch.puts[0].method, 'GET');
    },
  },
  {
    key: 'Http.post',
    params: { url: 'https://example.test/x', body: { a: 1 } },
    rpc: {},
    expect: ({ fetch }) => {
      const sent = fetch.puts[0];
      assert.equal(sent.method, 'POST');
      assert.equal(sent.body, '{"a":1}');
      assert.equal(sent.headers['Content-Type'], 'application/json');
    },
  },
  {
    key: 'Time.get-local-time',
    params: {},
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.utcIso, '2026-06-15T12:34:56.789Z');
      assert.equal(typeof ack.data.offsetMinutes, 'number');
      assert.equal(calls.length, 0);
    },
  },

  // --- Rooms ---------------------------------------------------------------
  {
    key: 'Rooms.search-rooms',
    params: { query: 'expo' },
    rpc: { 'explorer:searchRooms': ok({ rooms: [{ id: 'r-1' }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.rooms.length, 1);
      assert.deepEqual(calls[0].data, { networkId: 'roomful', offset: 0, size: 10, query: 'expo' });
    },
  },
  {
    key: 'Rooms.search-my-rooms',
    params: { filter: 'all' },
    rpc: { 'room:searchRoomsOfUser': ok({ rooms: [{ id: 'r-1' }] }) },
    expect: ({ calls }) => assert.equal(calls[0].data.filter, 'all'),
  },
  {
    key: 'Rooms.search-my-rooms',
    name: 'invites is a different RPC answering a different shape',
    params: { filter: 'invites' },
    rpc: { 'social:getUserInvitations': ok({ invitations: [{ room: { id: 'r-2' }, invitation: { id: 'i-1' } }] }) },
    expect: ({ ack, calls }) => {
      assert.equal(calls[0].ns, 'social:getUserInvitations');
      assert.equal(ack.data.rooms[0].id, 'r-2');
      assert.equal(ack.data.rooms[0].invitation.id, 'i-1');
    },
  },
  {
    key: 'Rooms.get-room',
    params: { roomId: 'r-1' },
    rpc: { 'room:getRoomBasicModel': ok({ room: { id: 'r-1' } }) },
    expect: ({ ack }) => assert.equal(ack.data.room.id, 'r-1'),
  },
  {
    key: 'Rooms.get-permissions',
    params: { roomId: 'r-1' },
    rpc: { 'room:permissions': ok({ permissions: { manage: true } }) },
    expect: ({ ack }) => assert.equal(ack.data.permissions.manage, true),
  },
  {
    key: 'Rooms.get-room-props',
    params: { roomId: 'r-1' },
    rpc: ROOM_PROPS,
    expect: ({ ack }) => {
      assert.equal(ack.data.propOrder.source, 'props-group');
      assert.deepEqual(ack.data.props.map((p) => p.navIndex), [0, 1, 2]);
      // An untitled content prop is named by what it SHOWS, falling back to
      // the asset's catalog name — never to its own id when there is one.
      assert.equal(ack.data.props[0].name, 'Gold Frame');
      assert.equal(ack.data.props[1].isTextProp, true, 'a Text prop is a section sign');
    },
  },
  {
    key: 'Rooms.get-room-props',
    name: 'a storyline override IS the room order',
    params: { roomId: 'r-1' },
    rpc: {
      ...ROOM_PROPS,
      'room:getRoom': ok({
        settings: { params: { 'storyline.overridenextpreviousstoryid': 'st-1' } },
        stories: [{ id: 'st-1', title: 'Tour', data: JSON.stringify({ frames: [{ propId: 'p-3' }, {}, { propId: 'p-1' }] }) }],
      }),
    },
    expect: ({ ack }) => {
      assert.equal(ack.data.propOrder.source, 'storyline');
      assert.deepEqual(ack.data.props.map((p) => p.id), ['p-3', 'p-1', 'p-2']);
      assert.equal(ack.data.props[2].navIndex, null, 'off the walk, and said so');
    },
  },
  {
    key: 'Rooms.get-prop',
    params: { roomId: 'r-1', propId: 'p-2' },
    rpc: ROOM_PROPS,
    expect: ({ ack }) => {
      assert.equal(ack.data.prop.id, 'p-2');
      assert.equal(ack.data.prop.navIndex, 1, 'the same index get-room-props gives it');
    },
  },
  {
    key: 'Rooms.get-room-prop-groups',
    params: { roomId: 'r-1' },
    rpc: ROOM_PROPS,
    expect: ({ ack }) => {
      assert.deepEqual(ack.data.groupIds, ['floor0+team', 'logo']);
      const team = ack.data.groups[0];
      assert.equal(team.propCount, 2);
      assert.equal(team.decorativePropCount, 1, 'the sign is counted, not listed');
      assert.deepEqual(team.labels, [{ propId: 'p-2', text: 'Our Team' }]);
      assert.equal(ack.data.groups[1].isLogoGroup, true);
    },
  },
  {
    key: 'Rooms.list-prop-team-members',
    params: { roomId: 'r-1', propId: 'p-1' },
    rpc: { 'social:getPropInvitations': ok({ invitations: [{ invitedUser: 'u-2' }] }) },
    expect: ({ ack }) => assert.equal(ack.data.invitations.length, 1),
  },
  {
    key: 'Rooms.invite-to-prop',
    params: { roomId: 'r-1', propId: 'p-1', invitedUser: 'u-2', permissions: { edit: true } },
    rpc: { 'social:inviteToProp': ok({ invitation: { id: 'i-1' } }) },
    expect: ({ calls }) => {
      // All five flags, always: a partial set reads as the rest being false.
      assert.deepEqual(calls[0].data.permissions, { view: true, comment: false, contribute: false, edit: true, manage: false });
      assert.equal(calls[0].data.customParams, null);
    },
  },
  {
    key: 'Rooms.delete-prop-invitation',
    params: { roomId: 'r-1', propId: 'p-1', invitedUser: 'u-2' },
    rpc: { 'social:deletePropInvitation': ok({}) },
    expect: ({ calls }) => assert.deepEqual(calls[0].data, { roomId: 'r-1', propId: 'p-1', invitedUser: 'u-2' }),
  },
  {
    key: 'Rooms.list-room-templates',
    params: {},
    rpc: {
      'room:listTemplateRooms': ok({
        templates: [
          { id: 't-1', name: 'Expo', tags: ['community', 'ai-friendly', 'prop-groups_5'], price: 0 },
          { id: 't-2', name: 'Private', tags: ['community'], price: 10 },
        ],
      }),
    },
    expect: ({ ack, calls }) => {
      // A server that ORed the tag filter would widen the build surface; the
      // check is repeated here, so it cannot.
      assert.deepEqual(ack.data.templates.map((t) => t.id), ['t-1']);
      assert.equal(ack.data.templates[0].groupCount, 5);
      assert.equal(ack.data.filteredOutCount, 1);
      assert.deepEqual(calls[0].data.tags, ['community', 'ai-friendly']);
    },
  },
  {
    key: 'Rooms.create-room-from-template',
    params: { templateId: 't-1', roomName: 'My Expo' },
    rpc: {
      'room:listTemplateRooms': ok({ templates: [{ id: 't-1', name: 'Expo', tags: ['community', 'ai-friendly'], price: 25 }] }),
      'room:createRoomFromTemplate': ok({ roomId: 'r-new' }),
    },
    expect: ({ ack, calls }) => {
      const create = calls.find((c) => c.ns === 'room:createRoomFromTemplate');
      // The price comes from the LISTING, not from the caller — a worker that
      // never saw the listing must not get a paid template refused.
      assert.equal(create.data.subscriptionPlan, 'one_time_payment');
      assert.equal(ack.data.paymentRequired, true);
      assert.equal(ack.data.price, 25);
      assert.match(ack.data.paymentInstructions, /Pay for Room/);
    },
  },
  {
    key: 'Rooms.paste-resources-into-prop',
    params: { roomId: 'r-1', propId: 'p-1', resourceIds: ['res-a', 'res-b'] },
    rpc: {
      ...ROOM_PROPS,
      ...PROP_SAVE,
      'room:getPropContent': ok({ content: [{ id: 'stub-1', fromTemplate: true }] }),
      'resource:createAndSubscribeToUploadSession': ok({ uploadSessionId: 'sess-1' }),
      'resource:createLinkResource': (payload) => ok({ resource: { id: `link-${payload.resource}` } }),
      'room:changePropContent': ok({}),
    },
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data.addedResourceIds, ['link-res-a', 'link-res-b'], 'in the caller\'s display order');
      assert.deepEqual(ack.data.removedTemplateStubs, ['stub-1']);
      // A link copy is staged in an upload session and MOVED: linking straight
      // under the prop's belonging is refused as "Invalid prop resources".
      const link = calls.find((c) => c.ns === 'resource:createLinkResource');
      assert.equal(link.data.belonging, 'uploadSession:user-1/sess-1');
      const move = calls.filter((c) => c.ns === 'room:changePropContent').pop();
      assert.deepEqual(move.data.moveToProp, ['link-res-a', 'link-res-b']);
      assert.equal(ack.data.sliderEnabled, true, 'two items is a slideshow');
    },
  },
  {
    key: 'Rooms.paste-resources-into-prop',
    name: 'a repeated paste is a no-op, not a second copy',
    params: { roomId: 'r-1', propId: 'p-1', resourceIds: ['res-a'] },
    rpc: {
      ...ROOM_PROPS,
      ...PROP_SAVE,
      'room:getPropContent': ok({ content: [{ id: 'link-1', linkId: 'res-a' }] }),
    },
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data.skippedAlreadyPresent, ['res-a']);
      assert.equal(ack.data.alreadyPresent, true);
      assert.equal(calls.filter((c) => c.ns === 'resource:createLinkResource').length, 0,
        'a timed-out paste that actually landed must not paste twice');
    },
  },
  {
    key: 'Rooms.paste-resources-into-prop',
    name: 'a presentation board is refused before anything is copied',
    params: { roomId: 'r-1', propId: 'p-1', resourceIds: ['res-a'] },
    rpc: {
      ...ROOM_PROPS,
      'asset:getPropAsset': () => ok({ asset: { tags: ['PresentationBoard'] } }),
    },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.UNSUPPORTED);
      assert.match(ack.error.message, /screen-share/);
      assert.equal(calls.filter((c) => c.ns === 'resource:createLinkResource').length, 0);
    },
  },
  {
    key: 'Rooms.paste-resources-into-prop-group',
    params: { roomId: 'r-1', groupIds: ['floor0+team'], resourceIds: ['res-a'] },
    rpc: {
      ...ROOM_PROPS,
      ...PROP_SAVE,
      'room:getPropContent': ok({ content: [] }),
      'resource:createAndSubscribeToUploadSession': ok({ uploadSessionId: 'sess-1' }),
      'resource:createLinkResource': (payload) => ok({ resource: { id: `link-${payload.resource}` } }),
      'room:changePropContent': ok({}),
    },
    expect: ({ ack }) => {
      assert.equal(ack.data.distribution, 'spread');
      assert.equal(ack.data.eligiblePropCount, 1, 'the sign cannot hold content');
      assert.equal(ack.data.placements.length, 1);
      assert.equal(ack.data.placements[0].propId, 'p-1');
      assert.deepEqual(ack.data.unplacedResourceIds, []);
    },
  },
  {
    key: 'Rooms.paste-resources-into-prop-group',
    name: 'a logo group replicates by default',
    params: { roomId: 'r-1', groupIds: ['logo'], resourceIds: ['res-a', 'res-b'] },
    rpc: {
      ...ROOM_PROPS,
      ...PROP_SAVE,
      'room:getPropContent': ok({ content: [] }),
      'resource:createAndSubscribeToUploadSession': ok({ uploadSessionId: 'sess-1' }),
      'resource:createLinkResource': (payload) => ok({ resource: { id: `link-${payload.resource}` } }),
      'room:changePropContent': ok({}),
    },
    expect: ({ ack }) => {
      assert.equal(ack.data.distribution, 'replicate', 'every logo on every frame');
      assert.deepEqual(ack.data.placements[0].resourceIds, ['res-a', 'res-b']);
    },
  },
  {
    key: 'Rooms.paste-resources-into-prop-group',
    name: 'an unknown group id names the ones that exist',
    params: { roomId: 'r-1', groupIds: ['nope'], resourceIds: ['res-a'] },
    rpc: ROOM_PROPS,
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.match(ack.error.message, /floor0\+team/);
    },
  },
  {
    key: 'Rooms.paste-resources-into-prop',
    name: 'a platform refusal keeps its own code, not a flattened 501',
    params: { roomId: 'r-1', propId: 'p-1', resourceIds: ['res-a'] },
    rpc: {
      ...ROOM_PROPS,
      'room:getPropContent': ok({ content: [] }),
      'resource:createAndSubscribeToUploadSession': ok({ uploadSessionId: 'sess-1' }),
      'resource:createLinkResource': (payload) => ok({ resource: { id: `link-${payload.resource}` } }),
      'room:changePropContent': { error: { status: true, code: 403, message: 'Invalid prop resources' } },
    },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, 403, '"you may not" and "it is gone" must not arrive as the same error');
      assert.match(ack.error.message, /Invalid prop resources/);
    },
  },
  {
    key: 'Rooms.rename-prop-group',
    params: { roomId: 'r-1', groupId: 'floor0+team', name: 'The Crew' },
    rpc: { ...ROOM_PROPS, ...PROP_SAVE },
    expect: ({ ack, calls }) => {
      // The SIGN is retitled, never the frames: a paste clears a frame's title
      // anyway, and a titled frame captions itself with the section's name.
      assert.deepEqual(ack.data.renamedLabelPropIds, ['p-2']);
      assert.equal(ack.data.hasLabels, true);
      const saved = calls.filter((c) => c.ns === 'room:updateProp');
      assert.equal(saved.length, 1);
      assert.equal(saved[0].data.prop.title, 'The Crew');
    },
  },

  // --- CMS -----------------------------------------------------------------
  {
    key: 'CMS.resource-upload',
    params: { files: [FILE] },
    rpc: UPLOAD,
    expect: ({ ack, calls, fetch }) => {
      assert.deepEqual(ack.data.resolved, [{ id: 'res-new', fileName: 'poster.png' }]);
      assert.deepEqual(ack.data.failed, []);
      assert.equal(ack.data.placed, 'app:app-1:userSortingTable:user-1');
      // The four steps, in order — three RPCs and the bucket PUT.
      assert.deepEqual(calls.map((c) => c.ns),
        ['resource:create', 'resource:getUploadLink', 'resource:completeUploadLink']);
      assert.equal(fetch.puts[0].method, 'PUT');
      assert.equal(fetch.puts[0].headers['Content-Range'], 'bytes 0-3/4');
    },
  },
  {
    key: 'CMS.resource-upload',
    name: 'a File the user picked in a browser, which has a method called `bytes`',
    params: { files: [new File([new Uint8Array([1, 2, 3, 4])], 'picked.png', { type: 'image/png' })] },
    rpc: UPLOAD,
    expect: ({ ack, fetch }) => {
      assert.deepEqual(ack.data.failed, []);
      assert.deepEqual(ack.data.resolved, [{ id: 'res-new', fileName: 'picked.png' }]);
      assert.equal(fetch.puts[0].headers['Content-Range'], 'bytes 0-3/4');
    },
  },
  {
    key: 'CMS.resource-upload',
    name: 'a prop scope stages then moves',
    params: { files: [FILE], roomId: 'r-1', propId: 'p-1' },
    rpc: { ...UPLOAD, 'room:changePropContent': ok({}) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.placed, 'room:r-1/p-1');
      const create = calls.find((c) => c.ns === 'resource:create');
      assert.equal(create.data.belonging, 'uploadSession:user-1');
      assert.deepEqual(calls.at(-1).data.moveToProp, ['res-new']);
    },
  },
  {
    key: 'CMS.resource-search',
    params: { roomId: 'r-1' },
    rpc: { 'resource:searchBelonging': ok({ resources: [{ id: 'res-1' }], hasMore: false }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.resources.length, 1);
      assert.equal(calls[0].data.belonging, 'roomSortingTable:r-1');
    },
  },
  {
    key: 'CMS.resource-search',
    name: 'filesOnly asks the platform for no folder records',
    params: { directoryId: 'd-1', filesOnly: true },
    rpc: { 'resource:searchBelonging': ok({ resources: [], hasMore: false }) },
    expect: ({ calls }) => {
      assert.equal(calls[0].data.belonging, 'directory:d-1');
      assert.equal(calls[0].data.filterBy, 'noDirectory');
    },
  },
  {
    key: 'CMS.resource-get',
    name: 'one id is one resource:get, answered as a list',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:get': (payload) => ok({ resource: { id: payload.resource, title: 'Chanukah' } }) },
    expect: ({ ack, calls }) => {
      assert.deepEqual(calls.map((c) => c.data), [{ resource: 'res-1' }]);
      assert.deepEqual(ack.data, { resources: [{ id: 'res-1', title: 'Chanukah' }], missing: [] });
    },
  },
  {
    key: 'CMS.resource-get',
    name: 'several ids keep their order, duplicates read once, the unreadable ones are missing',
    params: { resourceIds: ['res-1', 'res-x', 'res-2', 'res-1'] },
    rpc: {
      'resource:get': (payload) => (payload.resource === 'res-x'
        ? { error: { status: true, code: 801, message: 'Resource not found' } }
        : ok({ resource: { id: payload.resource } })),
    },
    expect: ({ ack, calls }) => {
      assert.equal(calls.length, 3);
      assert.deepEqual(ack.data, { resources: [{ id: 'res-1' }, { id: 'res-2' }], missing: ['res-x'] });
    },
  },
  {
    key: 'CMS.resource-get',
    name: 'no id, both forms, or more than 50 ids are refused before any RPC',
    params: { resourceIds: Array.from({ length: 51 }, (_, i) => `res-${i}`) },
    rpc: {},
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'CMS.resource-get',
    name: 'a call that never answered fails the whole read, rather than calling the file missing',
    params: { resourceIds: ['res-1', 'res-2'] },
    rpc: { 'resource:get': (payload) => (payload.resource === 'res-2' ? 'timeout' : ok({ resource: { id: 'res-1' } })) },
    expect: ({ ack }) => {
      assert.equal(ack.error.code, ERROR_CODES.TIMEOUT);
    },
  },
  {
    key: 'CMS.resource-delete',
    params: { resourceId: 'res-1', roomId: 'r-1', propId: 'p-1' },
    rpc: { 'room:changePropContent': ok({}) },
    expect: ({ ack, calls }) => {
      // DETACH, not delete: the resource may be on three other props.
      assert.equal(calls[0].ns, 'room:changePropContent');
      assert.deepEqual(calls[0].data.removeFromProp, ['res-1']);
      assert.equal(ack.data.detachedFrom, 'room:r-1/p-1');
    },
  },
  {
    key: 'CMS.resource-delete',
    name: 'with no scope the resource itself goes',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:delete': ok({}) },
    expect: ({ calls }) => assert.equal(calls[0].ns, 'resource:delete'),
  },

  // --- ApplicationStorage --------------------------------------------------
  {
    key: 'ApplicationStorage.resource-upload',
    params: { files: [FILE] },
    rpc: UPLOAD,
    expect: ({ ack, calls }) => {
      assert.deepEqual(ack.data.resolved, [{ id: 'res-new', fileName: 'poster.png' }]);
      assert.equal(calls[0].data.belonging, 'app:app-1:userSortingTable:user-1');
    },
  },
  {
    key: 'ApplicationStorage.resource-upload',
    name: 'without an application id the shelf has no name — 403, no upload',
    params: { files: [FILE] },
    applicationId: null,
    rpc: UPLOAD,
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.FORBIDDEN);
      assert.equal(calls.length, 0);
    },
  },
  {
    key: 'ApplicationStorage.resource-search',
    params: {},
    rpc: { 'resource:searchBelonging': ok({ resources: [], hasMore: false }) },
    expect: ({ calls }) => assert.equal(calls[0].data.belonging, 'app:app-1:userSortingTable:user-1'),
  },
  {
    key: 'ApplicationStorage.resource-delete',
    params: { resourceId: 'res-1' },
    rpc: { 'resource:delete': ok({}) },
    expect: ({ calls }) => assert.deepEqual(calls[0].data, { resourceId: 'res-1' }),
  },

  // --- Developer -----------------------------------------------------------
  {
    key: 'Developer.list-applications',
    params: {},
    appState: { listDeveloperApplications: async () => [{ appId: 'a-1' }] },
    expect: ({ ack }) => assert.equal(ack.data.applications.length, 1),
  },
  {
    key: 'Developer.create-application',
    params: { name: 'My App', icon: 'fa-rocket' },
    appState: { createDeveloperApplication: async (manifest) => ({ appId: 'my-app', ...manifest }) },
    expect: ({ ack }) => {
      assert.equal(ack.data.appId, 'my-app');
      assert.equal(ack.data.icon, 'fa-light fa-rocket', 'a bare name gets the app-wide default weight');
    },
  },
  {
    key: 'Developer.create-application',
    name: 'a non-URL url is a caller mistake, not a silent fallback',
    params: { name: 'My App', url: 'example.com' },
    appState: { createDeveloperApplication: async () => ({}) },
    expect: ({ ack }) => assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS),
  },

  // --- VerusWallet ---------------------------------------------------------
  {
    key: 'VerusWallet.get-balance',
    params: { agentId: 'agent-1' },
    appState: { getAgentWallet: async () => ({ identityName: 'alice@', iAddress: 'i-1', balance: 12.5, status: 'created' }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.balance, 12.5);
      assert.equal(calls.length, 0, 'the app reads the store cache and does not hit the network — nor do we');
    },
  },
  {
    key: 'VerusWallet.transfer',
    params: { agentId: 'agent-1', destination: 'bob@', amount: 3 },
    appState: { getAgentWallet: async () => ({ identityName: 'alice@', iAddress: 'i-1', status: 'created' }) },
    rpc: { 'verus:sendCurrency': ok({ txid: 'tx-1' }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.data.txid, 'tx-1');
      assert.deepEqual(calls[0].data, {
        fromIdentity: 'alice@', fromIAddress: 'i-1', destination: 'bob@', amount: 3, currency: null, memo: null,
      });
    },
  },
  {
    key: 'VerusWallet.transfer',
    name: 'a wallet still being created is refused before the spend',
    params: { agentId: 'agent-1', destination: 'bob@', amount: 3 },
    appState: { getAgentWallet: async () => ({ identityName: 'alice@', status: 'pending' }) },
    rpc: { 'verus:sendCurrency': ok({ txid: 'tx-1' }) },
    expect: ({ ack, calls }) => {
      assert.equal(ack.error.code, ERROR_CODES.INVALID_PARAMS);
      assert.equal(calls.length, 0);
    },
  },
];

// ===========================================================================
// The harness.
// ===========================================================================

/**
 * What a case builds its transport from, and so what an adapter that brings its
 * own surface (`makeServices`) is handed: the fakes the case scripts, the
 * registry of handlers whatever answers over the wire runs, and no cache.
 * @typedef {object} CaseEnvironment
 * @property {FakeAppState|null} appState
 * @property {ReturnType<typeof fakeFetch>} fetchImpl
 * @property {typeof CONFIG} config
 * @property {() => Date} now
 * @property {string|null} applicationId
 * @property {ServiceRegistry} registry
 * @property {null} cache
 */

/**
 * A case's environment, fresh: its app state (`null` when the case says so), a
 * recording `fetch`, the config, the clock, the application id (`null` when the
 * case says so) and a registry of every handler.
 * @param {object} testCase One of {@link CASES}.
 * @returns {CaseEnvironment}
 */
export function caseEnvironment(testCase) {
  return {
    appState: testCase.appState === null ? null : new FakeAppState(testCase.appState ?? {}),
    fetchImpl: fakeFetch({ answers: testCase.http }),
    config: CONFIG,
    now: NOW,
    applicationId: testCase.applicationId === null ? null : (testCase.applicationId ?? APPLICATION_ID),
    registry: registerAll(new ServiceRegistry()),
    cache: null,
  };
}

/**
 * @typedef {object} MadeServices
 * @property {import('../../src/services/api.js').ValuServiceApi} services
 * @property {() => unknown} [close] Shuts down what the adapter opened; runs when the case ends, pass or fail.
 */

/**
 * @param {object} options
 * @param {string} options.name Adapter name, for the test titles.
 * @param {(responder: Responder) => {socket: object}} [options.makeSocket]
 *   A socket adapter: the suite builds a `SocketTransport` and a `ServiceClient` over it.
 * @param {(responder: Responder, environment: CaseEnvironment) => MadeServices|Promise<MadeServices>} [options.makeServices]
 *   An adapter that is not a socket and brings its own surface, which is used
 *   in place of that transport and client. One of `makeSocket` and
 *   `makeServices` is required.
 * @param {(descriptor: import('../../src/services/descriptors.js').ServiceDescriptor) => number|null} [options.expectRefused]
 *   The code an adapter refuses `descriptor` with, by design, before the
 *   function runs, or `null` when it runs it. A refused function is checked
 *   for that refusal and for never reaching the wire, in place of its case's
 *   own expectations (which say what the function DOES, and the adapter will
 *   not let it). Absent, every case runs: the three socket adapters refuse
 *   nothing.
 */
export function runFunctionSuite({ name, makeSocket, makeServices, expectRefused }) {
  for (const testCase of CASES) {
    const descriptor = findDescriptor(testCase.key);
    const title = `${name}: ${testCase.key}${testCase.name ? ` — ${testCase.name}` : ''}`;

    test(title, async (t) => {
      assert.ok(descriptor, `${testCase.key} is not a declared function`);

      const responder = new Responder(testCase.rpc ?? {});
      const environment = caseEnvironment(testCase);
      const { appState, fetchImpl: fetch, applicationId, registry } = environment;

      let client;
      if (makeServices) {
        const made = await makeServices(responder, environment);
        if (made.close) t.after(() => made.close());
        client = made.services;
      } else {
        const { socket } = makeSocket(responder);
        const transport = new SocketTransport({
          socket,
          appState,
          fetchImpl: fetch,
          config: CONFIG,
          now: NOW,
          applicationId,
          registry,
        });
        client = new ServiceClient({ transport, cache: null });
      }

      // No cache and no retries: a per-function case asserts what the function
      // sends and answers, and both of those would blur it.
      const ack = await client.call(testCase.key, testCase.params, { retries: 0 });

      const refused = expectRefused?.(descriptor) ?? null;
      if (refused !== null) {
        assert.equal(ack.error?.code, refused, `${testCase.key} is refused with ${refused} by this adapter`);
        assert.equal(responder.calls.length, 0, 'a refused function never reaches the wire');
        return;
      }
      testCase.expect({ ack, calls: responder.calls, responder, appState, fetch });
    });
  }

  test(`${name}: every implemented function has a case`, () => {
    const covered = new Set(CASES.map((c) => c.key));
    const missing = SERVICE_DESCRIPTORS
      .map((d) => d.key)
      .filter((key) => !covered.has(key));
    assert.deepEqual(missing, [], 'a function without a conformance case is a function nobody ran');
  });
}
