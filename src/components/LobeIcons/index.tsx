import { BRANDING_MODEL_IDS } from '@lobechat/business-const';
import { DEFAULT_INBOX_AVATAR } from '@lobechat/const';
import type {
  ModelIcon as LobeModelIcon,
  ModelTag as LobeModelTag,
  ProviderCombine as LobeProviderCombine,
  ProviderIcon as LobeProviderIcon,
} from '@lobehub/icons';
import { Avatar, Center, cssVar, Icon, Skeleton, Tag } from '@lobehub/ui';
import { HatGlasses } from 'lucide-react';
import type { ComponentProps } from 'react';
import { lazy, Suspense } from 'react';

// The catalog-backed features of @lobehub/icons statically import every brand
// icon (~3 MB). Mounting them through lazy() keeps that catalog in one shared
// chunk that loads after paint instead of inside each route's closure.
const LazyModelIcon = lazy(() =>
  import('@/libs/modelIcon').then(({ ModelIcon }) => ({ default: ModelIcon })),
);
const LazyModelTag = lazy(() =>
  import('@/libs/modelIcon').then(({ ModelTag }) => ({ default: ModelTag })),
);
const LazyProviderIcon = lazy(() =>
  import('@/libs/providerIcon').then(({ ProviderIcon }) => ({ default: ProviderIcon })),
);
const LazyProviderCombine = lazy(() =>
  import('@/libs/providerIcon').then(({ ProviderCombine }) => ({ default: ProviderCombine })),
);

const DEFAULT_SIZE = 24;
/** Size `@lobehub/icons` gives a model icon when the caller passes none. */
const ICONS_DEFAULT_SIZE = 12;

const isBrandingModel = (model?: string) => !!model && BRANDING_MODEL_IDS.includes(model);

/** The inbox agent's avatar, standing in for the vendor mark of a model the product provides. */
const BrandingModelAvatar = ({
  className,
  model,
  shape,
  size = ICONS_DEFAULT_SIZE,
  style,
}: ComponentProps<typeof LobeModelIcon>) => (
  <Avatar
    alt={model}
    avatar={DEFAULT_INBOX_AVATAR}
    className={className}
    shape={shape}
    size={size}
    style={style}
  />
);

/**
 * Id prefix of models offered under a codename while their vendor stays undisclosed, such as
 * `stealth-cyber-v1`. Checked before the brand keywords, so an id never shows a vendor's mark.
 */
const ANONYMOUS_MODEL_PREFIX = 'stealth-';

const isAnonymousModel = (model?: string) =>
  !!model && model.toLowerCase().startsWith(ANONYMOUS_MODEL_PREFIX);

/** An incognito mark, standing in for the vendor mark of an anonymous model. */
const AnonymousModelIcon = ({
  className,
  shape = 'circle',
  size = ICONS_DEFAULT_SIZE,
  style,
  type = 'avatar',
}: ComponentProps<typeof LobeModelIcon>) => {
  if (type !== 'avatar')
    return (
      <Icon
        className={className}
        color={cssVar.colorTextSecondary}
        icon={HatGlasses}
        size={size}
        style={style}
      />
    );

  return (
    <Center
      className={className}
      flex={'none'}
      height={size}
      width={size}
      style={{
        background: cssVar.colorFillSecondary,
        borderRadius: shape === 'circle' ? '50%' : Math.floor(size * 0.1),
        ...style,
      }}
    >
      <Icon color={cssVar.colorTextSecondary} icon={HatGlasses} size={size * 0.7} />
    </Center>
  );
};

export const ModelIcon = (props: ComponentProps<typeof LobeModelIcon>) => {
  if (isBrandingModel(props.model)) return <BrandingModelAvatar {...props} />;
  if (isAnonymousModel(props.model)) return <AnonymousModelIcon {...props} />;

  const size = props.size ?? DEFAULT_SIZE;
  return (
    <Suspense fallback={<Skeleton height={size} width={size} />}>
      <LazyModelIcon {...props} />
    </Suspense>
  );
};

export const ProviderIcon = (props: ComponentProps<typeof LobeProviderIcon>) => {
  const size = props.size ?? DEFAULT_SIZE;
  return (
    <Suspense fallback={<Skeleton height={size} width={size} />}>
      <LazyProviderIcon {...props} />
    </Suspense>
  );
};

export const ModelTag = (props: ComponentProps<typeof LobeModelTag>) => {
  if (isBrandingModel(props.model)) {
    const { model, type: _type, ...rest } = props;
    return (
      <Tag icon={<BrandingModelAvatar model={model} />} {...rest}>
        {model}
      </Tag>
    );
  }

  if (isAnonymousModel(props.model)) {
    const { model, type = 'mono', ...rest } = props;
    return (
      <Tag icon={<AnonymousModelIcon model={model} type={type} />} {...rest}>
        {model}
      </Tag>
    );
  }

  return (
    <Suspense fallback={<Skeleton height={22} width={96} />}>
      <LazyModelTag {...props} />
    </Suspense>
  );
};

export const ProviderCombine = (props: ComponentProps<typeof LobeProviderCombine>) => {
  const size = props.size ?? DEFAULT_SIZE;
  return (
    <Suspense fallback={<Skeleton height={size} width={size * 4} />}>
      <LazyProviderCombine {...props} />
    </Suspense>
  );
};
