import { redisService } from '@/server/services/redis';

const SYNDICATION_URL = 'https://cdn.syndication.twimg.com/tweet-result';
const TIMEOUT_MS = 5000;
const MAX_IMAGES = 4;

/** A run of a post's text; with `url` it is a link. */
export interface TweetTextPart {
  text: string;
  url?: string;
}

export interface TweetImage {
  height: number;
  /** A still from a video or GIF rather than a photo. */
  isVideo: boolean;
  url: string;
  width: number;
}

export interface TweetPost {
  author: { avatar: string; handle: string; name: string; verified: boolean };
  createdAt: string;
  id: string;
  images: TweetImage[];
  text: TweetTextPart[];
  url: string;
}

export interface TweetPreview extends TweetPost {
  likeCount: number;
  quoted: TweetPost | null;
  replyCount: number;
}

/** The fields read from the syndication answer, the one `react-tweet` renders. */
interface SyndicationPost {
  created_at: string;
  entities?: { media?: { url: string }[]; urls?: SyndicationUrl[] };
  id_str: string;
  mediaDetails?: {
    media_url_https: string;
    original_info: { height: number; width: number };
    type: string;
  }[];
  /** Present when `text` is only the start of a long post. */
  note_tweet?: unknown;
  text: string;
  user: {
    is_blue_verified?: boolean;
    name: string;
    profile_image_url_https: string;
    screen_name: string;
    verified?: boolean;
  };
}

interface SyndicationUrl {
  display_url: string;
  expanded_url: string;
  url: string;
}

interface SyndicationTweet extends SyndicationPost {
  __typename: string;
  conversation_count?: number;
  favorite_count?: number;
  quoted_tweet?: SyndicationPost;
}

const decode = (text: string) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** X's own short links become what they stand for; the ones for media and the quote are dropped. */
const toText = (post: SyndicationPost, quotedId?: string): TweetTextPart[] => {
  const links = new Map((post.entities?.urls ?? []).map((link) => [link.url, link]));
  const media = new Set((post.entities?.media ?? []).map((item) => item.url));

  const parts: TweetTextPart[] = [];
  const push = (text: string, url?: string) => {
    const last = parts.at(-1);
    if (!url && last && !last.url) last.text += text;
    else if (text) parts.push(url ? { text, url } : { text });
  };

  for (const piece of post.text.split(/(https:\/\/t\.co\/\w+)/)) {
    const link = links.get(piece);
    if (media.has(piece)) continue;
    if (!link) push(decode(piece));
    else if (!quotedId || !link.expanded_url.endsWith(`/status/${quotedId}`))
      push(link.display_url, link.expanded_url);
  }

  const last = parts.at(-1);
  if (last && !last.url) last.text = last.text.trimEnd();
  if (post.note_tweet) push('…');
  return parts.filter((part) => part.text);
};

const toPost = (post: SyndicationPost, quotedId?: string): TweetPost => ({
  author: {
    // `_normal` is 48px; the same picture is served larger.
    avatar: post.user.profile_image_url_https.replace(/_normal(\.\w+)$/, '_200x200$1'),
    handle: post.user.screen_name,
    name: post.user.name,
    verified: !!(post.user.is_blue_verified || post.user.verified),
  },
  createdAt: post.created_at,
  id: post.id_str,
  images: (post.mediaDetails ?? []).slice(0, MAX_IMAGES).map((item) => ({
    height: item.original_info.height,
    isVideo: item.type !== 'photo',
    url: item.media_url_https,
    width: item.original_info.width,
  })),
  text: toText(post, quotedId),
  url: `https://x.com/${post.user.screen_name}/status/${post.id_str}`,
});

/** The token the endpoint expects, derived from the id the way X's embed script does. */
const tokenOf = (id: string) =>
  ((Number(id) / 1e15) * Math.PI).toString(36).replaceAll(/(0+|\.)/g, '');

const fetchTweet = async (id: string): Promise<TweetPreview | null> => {
  const query = new URLSearchParams({ id, lang: 'en', token: tokenOf(id) });
  const response = await fetch(`${SYNDICATION_URL}?${query}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`X answered ${response.status} for post ${id}`);

  const tweet = (await response.json()) as SyndicationTweet;
  // Deleted, protected and withheld posts come back as a tombstone.
  if (tweet.__typename !== 'Tweet') return null;

  return {
    ...toPost(tweet, tweet.quoted_tweet?.id_str),
    likeCount: tweet.favorite_count ?? 0,
    quoted: tweet.quoted_tweet ? toPost(tweet.quoted_tweet) : null,
    replyCount: tweet.conversation_count ?? 0,
  };
};

/** A public post on X for a link card; `null` when it is deleted, protected or never existed. */
export const getTweetPreview = (id: string): Promise<TweetPreview | null> =>
  redisService.tweets.remember(id, () => fetchTweet(id));
