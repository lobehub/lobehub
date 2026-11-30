import { BRANDING_PROVIDER } from '@lobechat/business-const';
import { Avatar, Badge, Center } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useLocation } from 'react-router';

import { ProductLogo } from '@/components/Branding/ProductLogo';
import { ProviderIcon } from '@/components/LobeIcons';
import { isCustomBranding } from '@/const/version';
import NavItem from '@/features/NavPanel/components/NavItem';
import { type AiProviderListItem } from '@/types/aiProvider';

interface ProviderItemProps extends AiProviderListItem {
  onClick: (id: string) => void;
}

const ProviderItem = memo<ProviderItemProps>(({ id, name, enabled, logo, onClick = () => {} }) => {
  const location = useLocation();

  // Extract providerId from pathname: /settings/provider/xxx -> xxx
  const activeKey = useMemo(() => {
    const pathParts = location.pathname.split('/');
    // pathname is like /settings/provider/all or /settings/provider/openai
    if (pathParts.length >= 4 && pathParts[2] === 'provider') {
      return pathParts[3];
    }
    return null;
  }, [location.pathname]);

  // `logo` wins over the vendor mark: a provider may ship its own brand icon
  // (custom providers always do, builtin ones when the vendor has no mark in
  // `@lobehub/icons`).
  const providerIcon = logo ? (
    <Avatar alt={name || id} avatar={logo} shape={'square'} size={22} style={{ borderRadius: 4 }} />
  ) : isCustomBranding && id === BRANDING_PROVIDER ? (
    <ProductLogo size={24} type={'flat'} />
  ) : (
    <ProviderIcon
      provider={id}
      shape={'square'}
      size={22}
      style={{ borderRadius: 4 }}
      type={'avatar'}
    />
  );

  return (
    <NavItem
      active={activeKey === id}
      icon={() => providerIcon}
      title={name}
      extra={
        enabled ? (
          <Center width={24}>
            <Badge status="success" />
          </Center>
        ) : undefined
      }
      onClick={() => {
        onClick(id);
      }}
    />
  );
});
export default ProviderItem;
