import { BRANDING_LOGO_URL, BRANDING_NAME } from '@lobechat/business-const';
import { type IconType } from '@lobehub/icons';
import { type FlexboxProps } from '@lobehub/ui';
import { Flexbox } from '@lobehub/ui';
import { type LobeChatProps } from '@lobehub/ui/brand';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type ReactNode } from 'react';
import { memo } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import Image from '@/libs/next/Image';
import { type ImageProps } from '@/libs/next/Image';

const styles = stylex.create({ extraTitle: { fontWeight: 300, whiteSpace: 'nowrap' } });

const CustomTextLogo = memo<FlexboxProps & { size: number }>(({ size, style, ...rest }) => {
  return (
    <Flexbox
      height={size}
      style={{
        fontSize: size / 1.5,
        fontWeight: 'bolder',
        userSelect: 'none',
        ...style,
      }}
      {...rest}
    >
      {BRANDING_NAME}
    </Flexbox>
  );
});

const CustomImageLogo = memo<Omit<ImageProps, 'alt' | 'src'> & { size: number }>(
  ({ size, ...rest }) => {
    return (
      <Image
        alt={BRANDING_NAME}
        height={size}
        src={BRANDING_LOGO_URL}
        unoptimized={true}
        width={size}
        {...rest}
      />
    );
  },
);

const Divider: IconType = (({ ref, size = '1em', style, ...rest }) => (
  <svg
    fill="none"
    height={size}
    ref={ref}
    shapeRendering="geometricPrecision"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ flex: 'none', lineHeight: 1, ...style }}
    viewBox="0 0 24 24"
    width={size}
    {...rest}
  >
    <path d="M16.88 3.549L7.12 20.451" />
  </svg>
)) as IconType;

const CustomLogo = memo<LobeChatProps>(
  ({ extra, size = ICON_DISPLAY_SIZE.sm, className, style, type, ...rest }) => {
    let logoComponent: ReactNode;

    switch (type) {
      case '3d':
      case 'flat': {
        logoComponent = <CustomImageLogo size={size} style={style} {...rest} />;
        break;
      }
      case 'mono': {
        logoComponent = (
          <CustomImageLogo size={size} style={{ filter: 'grayscale(100%)', ...style }} {...rest} />
        );
        break;
      }
      case 'text': {
        logoComponent = <CustomTextLogo size={size} style={style} {...rest} />;
        break;
      }
      case 'combine': {
        logoComponent = (
          <>
            <CustomImageLogo size={size} />
            <CustomTextLogo size={size} style={{ marginLeft: Math.round(size / 4) }} />
          </>
        );

        if (!extra)
          logoComponent = (
            <Flexbox horizontal align={'center'} flex={'none'} {...rest}>
              {logoComponent}
            </Flexbox>
          );

        break;
      }
      default: {
        logoComponent = <CustomImageLogo size={size} style={style} {...rest} />;
        break;
      }
    }

    if (!extra) return logoComponent;

    const extraSize = Math.round((size / 3) * 1.9);

    return (
      <Flexbox horizontal align={'center'} className={className} flex={'none'} {...rest}>
        {logoComponent}
        <Divider size={extraSize} style={{ color: cssVar.colorFill }} />
        <div className={stylex.props(styles.extraTitle).className} style={{ fontSize: extraSize }}>
          {extra}
        </div>
      </Flexbox>
    );
  },
);

export default CustomLogo;
