import { useTranslation } from 'react-i18next';

/**
 * Display name of a channel platform. The server sends one English name per platform; locales
 * that call it something else (钉钉, 企业微信, 飞书) add `channel.platform.<id>.name`, and the
 * rest keep the server's name.
 */
export const usePlatformName = () => {
  const { t } = useTranslation('agent');
  return (platform: { id: string; name: string }) =>
    t(`channel.platform.${platform.id}.name` as 'channel.platform.default.description', {
      defaultValue: platform.name,
    });
};
