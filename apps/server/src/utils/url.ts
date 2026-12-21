import urlJoin from 'url-join';

const siteUrl = 'https://lobechat.com';

export const getCanonicalUrl = (...paths: string[]) => urlJoin(siteUrl, ...paths);
