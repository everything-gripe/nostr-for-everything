import 'websocket-polyfill'
import ogs from 'open-graph-scraper'
import probeImageSize from 'probe-image-size'
import {nip05, nip19, SimplePool} from "nostr-tools";
import {Everything} from "everything-sdk";

// NIP-72 moderated communities (Reddit-style). NIP-29 relay groups are future work.
const KIND_NOTE = 1
const KIND_COMMUNITY = 34550
const KIND_COMMUNITY_POST = 1111
const KIND_APPROVAL = 4550
const KIND_PROFILE = 0

const urlRegex = /https?:\/\/(?:www\.)?([-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6})\b[-a-zA-Z0-9()@:%_+.~#?&\/=]*/gm
const onlyUrlRegex = new RegExp(`^${urlRegex.source}$`)
const tagRegex = /(#\[(\d+)])/gm
const hashtagRegex = /(#(\w+))/gm
const nostrRegex = /(nostr:(\w+))/gm

const imageBaseUrl = process.env.VERCEL_ENV ? `reddit-to-nostr-images.vercel.app` : 'preview.redd.it';

const DEFAULT_RELAYS = [
        // "wss://relay.damus.io",
        // "wss://nostr-pub.wellorder.net",
        // "wss://nostr.mom",
        // "wss://no.str.cr",
        "wss://nostr.wine",
        // "wss://e.nos.lol",
        // "wss://relay.nostrdocs.com",
        // "wss://nostr-pub1.southflorida.ninja",
        // "wss://relay.lacosanostr.com",
        // "wss://relay.727whiskey.com",
        // "wss://nostr.topeth.info",
        // "wss://nostr.bongbong.com",
        // "wss://nostr.bitcoiner.social",
        // "wss://nostr.w3ierd.tech",
        // "wss://nostr-relay.derekross.me",
        // "wss://relay.nostr.bg",
        // "wss://nostr.bitcoiner.social",
        "wss://nos.lol",
        // "wss://relay.nostr.ch",
        // "wss://relay.mostr.pub",
        // "wss://atlas.nostr.land",
        // "wss://relay.nostr.com.au",
        // "wss://puravida.nostr.land",
        // "wss://relay.nostrich.de",
        "wss://relay.orangepill.dev",
        "wss://nostr.orangepill.dev",
        // "wss://relay.plebstr.com",
        // "wss://rsslay.nostr.moe",
        // "wss://eden.nostr.land",
        // "wss://relay.snort.social",
        // "wss://relay.nostr.band",
        // "wss://relay.nostrati.com",
        // "wss://nostr.inosta.cc",
        // "wss://nostr.gives.africa",
        // "wss://nostr.oxtr.dev",
        // "wss://nostr.milou.lol",
        // "wss://nostr.sandwich.farm",
        // "wss://nostr.mutinywallet.com",
        // "wss://expensive-relay.fiatjaf.com",
        // "wss://nostr-relay.wlvs.space",
        // "wss://nostr.rocks",
        // "wss://nostr.fmt.wiz.biz",
        // "wss://nostr.orangepill.dev"
]

/** Split Everything `host:entity` into [entity, host?] (same rules as other adapters). */
function splitEntity(value) {
    const at = value.indexOf('@')
    if (at !== -1) {
        return [value.slice(0, at), value.slice(at + 1) || undefined]
    }
    const colon = value.lastIndexOf(':')
    if (colon !== -1 && value.includes('.', 0) && colon > value.indexOf('.')) {
        return [value.slice(colon + 1), value.slice(0, colon) || undefined]
    }
    return [value, undefined]
}

function decodePubkeyHint(hint) {
    if (!hint) return undefined
    if (/^[0-9a-f]{64}$/i.test(hint)) return hint.toLowerCase()
    if (hint.startsWith('npub')) {
        try {
            return nip19.decode(hint).data
        } catch {
            return undefined
        }
    }
    return undefined
}

function parseCommunityRef(group) {
    const [entity, host] = splitEntity(group || '')
    let authorPubkey = decodePubkeyHint(host)

    if (!authorPubkey && entity.includes(':')) {
        const colon = entity.indexOf(':')
        const maybePubkey = entity.slice(0, colon)
        const decoded = decodePubkeyHint(maybePubkey)
        if (decoded) {
            authorPubkey = decoded
            return {dTag: entity.slice(colon + 1), authorPubkey, publicName: group}
        }
    }

    return {dTag: entity, authorPubkey, publicName: group}
}

function communityCoordinate(pubkey, dTag) {
    return `${KIND_COMMUNITY}:${pubkey}:${dTag}`
}

function deduplicateCommunityDefinitions(events) {
    const byCoord = {}
    for (const event of events) {
        const d = event.tags?.find(tag => tag[0] === 'd')?.[1]
        if (!d) continue
        const coord = communityCoordinate(event.pubkey, d)
        if (!byCoord[coord] || event.created_at > byCoord[coord].created_at) {
            byCoord[coord] = event
        }
    }
    return Object.values(byCoord)
}

function parseCommunityFromEvent(event) {
    const dTag = event.tags?.find(tag => tag[0] === 'd')?.[1] ?? ''
    const name = event.tags?.find(tag => tag[0] === 'name')?.[1] ?? dTag
    const description = event.tags?.find(tag => tag[0] === 'description')?.[1] ?? ''
    const imageTag = event.tags?.find(tag => tag[0] === 'image')
    const moderators = (event.tags ?? [])
        .filter(tag => tag[0] === 'p' && tag[3] === 'moderator')
        .map(tag => tag[1])
    const relays = (event.tags ?? [])
        .filter(tag => tag[0] === 'relay')
        .map(tag => tag[1])
        .filter(Boolean)
    return {
        event,
        dTag,
        name,
        description,
        image: imageTag?.[1],
        imageSize: imageTag?.[2],
        moderators,
        relays,
        coordinate: communityCoordinate(event.pubkey, dTag),
        pubkey: event.pubkey,
    }
}

export async function resolveCommunity(group) {
    const {dTag, authorPubkey} = parseCommunityRef(group)
    if (!dTag) return null

    const filter = {kinds: [KIND_COMMUNITY], '#d': [dTag]}
    if (authorPubkey) filter.authors = [authorPubkey]

    const events = deduplicateCommunityDefinitions(await getEvents({limit: 25, filter}))
    if (!events.length) return null

    if (!authorPubkey && events.length > 1) {
        events.sort((left, right) => right.created_at - left.created_at)
    }

    return parseCommunityFromEvent(events[0])
}

function relaysForCommunity(community) {
    if (!community?.relays?.length) return DEFAULT_RELAYS
    return [...new Set([...community.relays, ...DEFAULT_RELAYS])]
}

async function getEvents({limit, filter = {}, relays = DEFAULT_RELAYS}) {
    const pool = new SimplePool()

    const {filterFunc, kinds, ...relayFilter} = filter
    const eventKinds = kinds ?? [KIND_NOTE]

    let events = await pool.list(relays, [
        {
            limit,
            kinds: eventKinds,
            ...relayFilter
        }
    ])

    if (filterFunc) {
        events = events.filter(filterFunc)
    }

    return events.sort((eventLeft, eventRight) => eventRight.created_at - eventLeft.created_at);
}

function deduplicateById(events) {
    const seen = new Set()
    const out = []
    for (const event of events) {
        if (seen.has(event.id)) continue
        seen.add(event.id)
        out.push(event)
    }
    return out
}

function isCommunityTopLevel(event, coordinate) {
    const matchesCommunity = (tagName) =>
        (event.tags ?? []).some(tag => tag[0] === tagName && tag[1] === coordinate)

    if (event.kind === KIND_COMMUNITY_POST) {
        const scopedToCommunity = matchesCommunity('A') || matchesCommunity('a')
        const hasParent = (event.tags ?? []).some(
            tag => (tag[0] === 'e' || tag[0] === 'E') && tag[3] !== 'mention'
        )
        return scopedToCommunity && !hasParent
    }
    if (event.kind === KIND_NOTE) {
        return matchesCommunity('a') && isNotReply(event)
    }
    return false
}

/**
 * When moderator kind-4550 approvals exist on relays, only approved posts are returned.
 * If relays return no approvals, all posts are shown (relays may not index approvals).
 */
async function filterByModeratorApprovals(events, community) {
    const moderators = community.moderators ?? []
    if (!moderators.length) return events

    const approvals = await getEvents({
        limit: 500,
        relays: relaysForCommunity(community),
        filter: {
            kinds: [KIND_APPROVAL],
            '#a': [community.coordinate],
        }
    })

    const moderatorApprovals = approvals.filter(approval => moderators.includes(approval.pubkey))
    if (!moderatorApprovals.length) {
        return events
    }

    const approvedIds = new Set()
    for (const approval of moderatorApprovals) {
        const eventId = approval.tags?.find(tag => tag[0] === 'e')?.[1]
        if (eventId) approvedIds.add(eventId)
    }

    return events.filter(event => approvedIds.has(event.id))
}

async function getEventById(id) {
    const events = await getEvents({
        limit: 1,
        filter: {ids: [id], kinds: [KIND_COMMUNITY_POST, KIND_NOTE]}
    })
    return events[0]
}

export async function getCommunityPosts(limit, group, relayFilter = {}) {
    const community = await resolveCommunity(group)
    const publicName = parseCommunityRef(group).publicName || community?.name || group
    const coordinate = community?.coordinate

    let events = []
    if (coordinate) {
        const shared = {
            limit,
            relays: relaysForCommunity(community),
            filter: {
                ...relayFilter,
                filterFunc: event => isCommunityTopLevel(event, coordinate)
            }
        }
        const [nip72Posts, legacyPosts] = await Promise.all([
            getEvents({
                ...shared,
                filter: {...shared.filter, kinds: [KIND_COMMUNITY_POST], '#A': [coordinate]}
            }),
            getEvents({
                ...shared,
                filter: {...shared.filter, kinds: [KIND_NOTE], '#a': [coordinate]}
            }),
        ])
        events = deduplicateById([...nip72Posts, ...legacyPosts])
        events = await filterByModeratorApprovals(events, community)
    } else {
        events = await getEvents({
            limit,
            filter: {
                kinds: [KIND_NOTE],
                '#t': [parseCommunityRef(group).dTag],
                filterFunc: isNotReply,
                ...relayFilter
            }
        })
    }

    const authors = await getEventAuthors(events)
    return {
        kind: "Listing",
        data: {
            after: events[events.length - 1]?.created_at,
            dist: events.length,
            modhash: "",
            geo_filter: null,
            children: await Promise.all(events.map(event => convertEventToPost(event, authors, publicName))),
            before: null
        }
    }
}

export async function getGroup(group) {
    const {dTag, publicName} = parseCommunityRef(group)
    const community = await resolveCommunity(group)

    if (!community) {
        return Everything.group({
            name: `t5_${dTag}`,
            display_name: dTag,
            display_name_prefixed: `r/${publicName || dTag}`,
            public_description: '',
            subreddit_type: 'public',
            url: `/r/${publicName || dTag}/`,
        })
    }

    let iconSize = null
    if (community.imageSize) {
        const [width, height] = community.imageSize.split('x').map(Number)
        if (width && height) iconSize = [width, height]
    }

    return Everything.group({
        name: `t5_${community.coordinate}`,
        display_name: community.name,
        display_name_prefixed: `r/${publicName || community.name}`,
        title: community.name,
        public_description: community.description,
        description: community.description,
        icon_img: community.image ?? '',
        community_icon: community.image ?? '',
        icon_size: iconSize,
        subreddit_type: 'public',
        url: `/r/${publicName || community.name}/`,
        created: community.event.created_at,
        created_utc: community.event.created_at,
    })
}

export async function getPubkey(user) {
    const parenthesesRegex = /\((.*?)\)$/
    const parenthesesMatch = user.match(parenthesesRegex)
    if (parenthesesMatch) {
        user = parenthesesMatch[1]
    }

    const userNpubRegex = /(npub\w+)/
    const npubMatch = user.match(userNpubRegex)
    if (npubMatch) {
        user = nip19.decode(npubMatch[1]).data
    } else {
        nip05.useFetchImplementation(require('node-fetch'))
        user = (await nip05.queryProfile(user))?.pubkey
    }

    return user
}

export async function getUser(pubkey) {
    const user = JSON.parse(deduplicateEventsByLatestVersion(await getEvents({
        limit: 1,
        filter: {
            kinds: [KIND_PROFILE],
            authors: [pubkey]
        }
    }))[0]?.content || '{}')

    return {
        kind: "t2",
        data: {
            icon_img: user.picture,
            name: displayNameOrUsername(user, pubkey),
            id: pubkey,
            subreddit: {
                public_description: user.about,
                display_name: displayNameOrUsername(user, pubkey),
                display_name_prefixed: `${displayNameOrUsername(user, pubkey)}`,
                url: `/u/${username(user, pubkey)}`,
                subreddit_type: "user",
                icon_img: user.picture,
            }
        }
    }
}

async function getEventAuthors(events) {
    if (!events?.length) return {}

    const authors = [...new Set(events.map(event => event.pubkey))]
    const authorEvents = deduplicateEventsByLatestVersion(await getEvents({
        filter: {
            kinds: [KIND_PROFILE],
            authors
        }
    }))

    return Object.fromEntries(authorEvents.map(event => [event.pubkey, JSON.parse(event.content)]));
}

export async function getPosts(limit, filter = {}, subreddit) {
    filter.filterFunc = isNotReply
    const events = await getEvents({limit, filter});
    const authors = await getEventAuthors(events);

    return {
        kind: "Listing",
        data: {
            after: events[events.length -1]?.created_at,
            dist: events.length,
            modhash: "",
            geo_filter: null,
            children: await Promise.all(events.map(async event => await convertEventToPost(event, authors, subreddit))),
            before: null
        }
    }
}

function deduplicateEventsByLatestVersion(events) {
    const deduplicated = {};

    for (const event of events) {
        const pubkey = event.pubkey
        const createdAt = event.created_at

        if (!(pubkey in deduplicated) || createdAt > deduplicated[pubkey].created_at) {
            deduplicated[pubkey] = event
        }
    }

    return Object.values(deduplicated)
}

export async function getNestedComments(ids, limit, filter = {}, subreddit) {
    const postEvent = await getEventById(ids.postId)
    const post = {
        kind: "Listing",
        data: {
            after: null,
            dist: postEvent ? 1 : 0,
            modhash: "",
            geo_filter: null,
            children: postEvent
                ? [await convertEventToPost(postEvent, await getEventAuthors([postEvent]), subreddit)]
                : [],
            before: null
        }
    }

    let comment
    if (ids.commentId) {
        comment = await getEventById(ids.commentId)
    }

    const replyKinds = [KIND_COMMUNITY_POST, KIND_NOTE]
    const events = await getEvents({
        limit,
        filter: {
            kinds: replyKinds,
            filterFunc: isReply,
            '#e': [ids.postId],
            ...filter
        },
    });

    if (comment) {
        const replyEvents = await getEvents({
            limit,
            filter: {
                kinds: replyKinds,
                filterFunc: isReply,
                '#e': [ids.commentId],
                ...filter
            },
        });

        events.push(comment, ...replyEvents)
    }

    const authors = await getEventAuthors(events);

    return [post, {
        kind: "Listing",
        data: {
            after: events[events.length -1]?.created_at,
            dist: events.length,
            modhash: "",
            geo_filter: null,
            children: await nestEvents(ids.postId, events, authors, subreddit),
            before: null
        }
    }]
}


export async function getFlatComments(limit, filter = {}, subreddit) {
    const events = await getEvents({
        limit,
        filter: {
            kinds: [KIND_COMMUNITY_POST, KIND_NOTE],
            filterFunc: isReply,
            ...filter
        }
    });

    const authors = await getEventAuthors(events);

    return {
        kind: "Listing",
        data: {
            after: events[events.length -1]?.created_at,
            dist: events.length,
            modhash: "",
            geo_filter: null,
            children: await Promise.all(events.map(async event => {
                const postId = getReplyIds(event).rootId
                return await convertEventToComment(postId, event, authors, subreddit)
            })),
            before: null
        }
    }
}

export async function getPostsAndComments(limit, filter = {}, subreddit) {
    const events = await getEvents({
        limit,
        filter: {
            kinds: [KIND_NOTE, KIND_COMMUNITY_POST],
            ...filter
        }
    });

    const authors = await getEventAuthors(events);

    return {
        kind: "Listing",
        data: {
            after: events[events.length -1]?.created_at,
            dist: events.length,
            modhash: "",
            geo_filter: null,
            children: await Promise.all(events.map(async event => {
                if (isReply(event)) {
                    const postId = getReplyIds(event).rootId
                    return await convertEventToComment(postId, event, authors)
                } else {
                    return await convertEventToPost(event, authors, subreddit)
                }
            })),
            before: null
        }
    }
}

function getReplyIds(event) {
    const ids = {}
    for (const tag of event.tags || []) {
        if (tag[0] === "e" || tag[0] === "E") {
            const eventId = tag[1];
            if (tag.length === 2) {
                if (!ids.rootId) {
                    ids.rootId = eventId
                }
                ids.replyId = eventId
            } else if (tag.length >= 4) {
                const marker = tag[3];

                //TODO: Consider if there is no marker
                if (marker === "root") {
                    ids.rootId = eventId
                } else if (marker === "reply") {
                    ids.replyId = eventId;
                } else if (marker === "mention") {

                }
            }
        }
    }
    return ids;
}

async function nestEvents(rootId, flatEvents, authors, subreddit) {
    const events = {};

    for (const event of flatEvents) {

        let replyIds = getReplyIds(event)

        const parentId = replyIds.replyId ?? replyIds.rootId
        events[parentId] ??= [];
        events[parentId].push({event, comment: await convertEventToComment(replyIds.rootId, event, authors, subreddit)})
    }

    for (const eventId in events) {
        events[eventId].sort((leftEvent, rightEvent) => rightEvent.event.created_at - leftEvent.event.created_at)
        for (const event of events[eventId]) {
            const replies = events[event.event.id]
            if (replies) {
                event.comment.data.replies = {
                    kind: "Listing",
                    data: {
                        after: null,
                        dist: null,
                        modhash: "",
                        geo_filter: null,
                        children: replies.map(event => event.comment),
                        before: null
                    }
                }
            }
        }
    }

    return events[rootId]?.map(event => event.comment) ?? [];
}

export const displayNameOrUsername = (user, pubkey) => displayName(user) || username(user, pubkey)
export const displayName = (user) => user.display_name || user.displayName || user.name || user.username
export const username = (user, pubkey) => user.nip05 || nip19.npubEncode(pubkey)
export const author = (user, pubkey)=> user ? displayName(user) ? `${displayName(user)} (${username(user, pubkey)})` : username(user, pubkey) : nip19.npubEncode(pubkey);
export const subject = event => event.tags.find(tag => tag[0] === 'subject')?.[1] || ''
export const isNotReply = event => !isReply(event)
//TODO: Consider if there is no marker
export const processContent = async event => {
    const mediaMetadata = {}

    const content = await(await(await(await event.content
        .replaceAll(hashtagRegex, '[$1](/r/$2)')
        .replaceAllAsync(tagRegex, async (substring, ...args) => await tagToUrl(event, substring, ...args)))
        .replaceAllAsync(nostrRegex, nip21ToUrl))
        .replaceAllAsync(urlRegex, async (substring, ...args) => {
            const imageUrl = substring

            try {
                const imageSize = await probeImageSize(imageUrl)
                let imageUrlEncoded = encodeURIComponent(imageUrl).replace(/\.(?![^.]+$)/g, '%2E')
                const imageId = imageUrlEncoded.substring(0, imageUrlEncoded.length -(imageSize.type.length + 1))

                mediaMetadata[imageId] = {
                    id: imageId,
                    status: "valid",
                    e: "Image",
                    m: `image/${imageSize.type}`,
                    p: [{
                        y: imageSize.height,
                        x: imageSize.width,
                        u: `https://${imageBaseUrl}/${imageUrlEncoded}?width=${imageSize.width}&amp;format=pjpg&amp;auto=webp&amp;v=enabled&amp;s=9cc0b6d6a1681042ab2726257ecaa105c621212e`
                    }],
                    s: {
                        y: imageSize.height,
                        x: imageSize.width,
                        u: `https://${imageBaseUrl}/${imageUrlEncoded}?width=${imageSize.width}&amp;format=pjpg&amp;auto=webp&amp;v=enabled&amp;s=9cc0b6d6a1681042ab2726257ecaa105c621212e`,
                        [imageSize.type]: `https://${imageBaseUrl}/${imageUrlEncoded}?width=${imageSize.width}&amp;format=pjpg&amp;auto=webp&amp;v=enabled&amp;s=9cc0b6d6a1681042ab2726257ecaa105c621212e`,
                    },
                }

                return `https://${imageBaseUrl}/${imageUrlEncoded}?width=${imageSize.width}&amp;format=pjpg&amp;auto=webp&amp;v=enabled&amp;s=9cc0b6d6a1681042ab2726257ecaa105c621212e`
            } catch (e) {
                return substring
            }
        }))

    return {content, mediaMetadata}
}

export const isReply = event => (event.tags ?? [])
    .filter(tag => tag[0] === "e" || tag[0] === "E")
    .some(tag => tag[3] !== "mention")

async function convertEventToPost(event, authors, subreddit = "") {
    let title = subject(event) || event.tags?.find(tag => tag[0] === 'title')?.[1] || ''
    const subreddit_name_prefixed = `r/${subreddit}`
    const finalAuthor = author(authors[event.pubkey], event.pubkey)
    const author_fullname = `t2_${event.pubkey}`
    // convertedData.data.name = authors[event.pubkey].display_name
    // convertedData.data.name = `t3_${eventResponse.id}`;
    const id = event.id;
    const created_utc = event.created_at;
    const permalink = `/r/${subreddit}/comments/${id}`


    // convertedData.data.title = "----------------------------------------------------"
    const contentTrimmed = event.content.trim();
    const match = contentTrimmed.match(onlyUrlRegex);

    const linkTag = event.tags?.find(tag => tag[0] === 'r')?.[1]
        || event.tags?.find(tag => tag[0] === 'url')?.[1]

    if (match) {
        var url = contentTrimmed
        var domain = match[1]
        var is_self = false
        var post_hint = "link"
    } else if (linkTag && onlyUrlRegex.test(linkTag)) {
        url = linkTag
        const linkMatch = linkTag.match(onlyUrlRegex)
        domain = linkMatch?.[1]
        is_self = false
        post_hint = "link"
    } else {
        const processed = await processContent(event)

        url = `https://nostr.z.gripe${permalink}`
        // title ||= processed.content.split(/\r?\n|\r|\n/g)[0] || ''
        var selftext = processed.content
        is_self = true
        var media_metadata = processed.mediaMetadata
    }


    const convertedData = Everything.post({
        id,
        title,
        url,
        subreddit,
        subreddit_name_prefixed,
        permalink,
        author: finalAuthor,
        author_fullname,
        created_utc,
        selftext: selftext || '',
        selftext_html: selftext || '',
        is_self,
        domain: domain || '',
        media_metadata,
        post_hint: post_hint || ''
    })

    if (match) {
        await convertedData.data.buildMetadata()
    }


    return convertedData;
}


async function keyToUrl(decoded) {
    switch (decoded.type) {
        case 'npub':
            // case 'nsec':
            const user = await getUser(decoded.data)
            return `[${user.data.subreddit.display_name}](${user.data.subreddit.url})`
        case 'note':
            return `/comments/${decoded.data}`
    }
}

async function nip21ToUrl(substring, ...args) {
    const decoded = nip19.decode(args[1])
    return (await keyToUrl(decoded, substring)) || substring;
}

function tagToUrl(event, substring, ...args) {
    const tag = event.tags[Number(args[1])]
    switch (tag[0]) {
        case 'p':
            return keyToUrl({type: 'npub', data: tag[1]})
        case 'e':
            return keyToUrl({type: 'note', data: tag[1]} )
    }

    return substring
}

async function convertEventToComment(postId, event, authors, subreddit = "") {
    const processed = await processContent(event)
    const replyIds = getReplyIds(event)
    const directParentId = replyIds.replyId ?? postId
    const subreddit_name_prefixed = subreddit ? `r/${subreddit}` : ''
    const permalink = subreddit
        ? `/r/${subreddit}/comments/${postId}/_/${event.id}/`
        : `/comments/${postId}/_/${event.id}/`

    return Everything.comment({
        subreddit,
        subreddit_name_prefixed,
        author: author(authors[event.pubkey], event.pubkey),
        id: event.id,
        name: `t1_${event.id}`,
        author_fullname: `t2_${event.pubkey}`,
        link_id: `t3_${postId}`,
        parent_id: directParentId === postId ? `t3_${postId}` : `t1_${directParentId}`,
        body: processed.content,
        body_html: processed.content,
        media_metadata: processed.mediaMetadata,
        created: event.created_at,
        created_utc: event.created_at,
        permalink,
        link_permalink: permalink,
    })
}


String.prototype.replaceAllAsync = async function(regex, asyncFn) {
    const promises = [];
    this.replaceAll(regex, (match, ...args) => {
        const promise = asyncFn(match, ...args);
        promises.push(promise);
    });
    const data = await Promise.all(promises);
    return this.replaceAll(regex, () => data.shift());
}
