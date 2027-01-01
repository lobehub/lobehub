import type { IconAvatarProps, IconCombineProps, IconType } from '@lobehub/icons';
import { IconAvatar, IconCombine } from '@lobehub/icons';
import type { ComponentProps, FC } from 'react';
import { memo } from 'react';

const TITLE = 'Orvado';
const PETAL_PATH = 'M30.50 16.00A14.5 14.5 0 0 1 23.68 28.30L13.09 21.47A14 14 0 0 0 30.50 16.00Z';
const PETAL_ROTATIONS = [
  { angle: 0, fill: '#ff5fa8' },
  { angle: 60, fill: '#ff7a59' },
  { angle: 120, fill: '#ffb443' },
  { angle: 180, fill: '#a56bff' },
  { angle: 240, fill: '#7a4dff' },
  { angle: 300, fill: '#d63cf0' },
] as const;

type OrvadoSvgProps = ComponentProps<IconType>;

const OrvadoMono = (({ ref, size = '1em', style, ...rest }: OrvadoSvgProps) => (
  <svg
    fill="currentColor"
    height={size}
    ref={ref}
    style={{ flex: 'none', lineHeight: 1, ...style }}
    viewBox="0 0 32 32"
    width={size}
    xmlns="http://www.w3.org/2000/svg"
    {...rest}
  >
    <title>{TITLE}</title>
    <g fill="currentColor">
      {PETAL_ROTATIONS.map(({ angle }) => (
        <path d={PETAL_PATH} key={angle} transform={`rotate(${angle} 16 16)`} />
      ))}
    </g>
  </svg>
)) as unknown as IconType;

const OrvadoColor = (({ ref, size = '1em', style, ...rest }: OrvadoSvgProps) => (
  <svg
    height={size}
    ref={ref}
    style={{ flex: 'none', lineHeight: 1, ...style }}
    viewBox="0 0 32 32"
    width={size}
    xmlns="http://www.w3.org/2000/svg"
    {...rest}
  >
    <title>{TITLE}</title>
    {PETAL_ROTATIONS.map(({ angle, fill }) => (
      <path d={PETAL_PATH} fill={fill} key={angle} transform={`rotate(${angle} 16 16)`} />
    ))}
  </svg>
)) as unknown as IconType;

const OrvadoAvatar = memo<Omit<IconAvatarProps, 'Icon'>>(({ ...rest }) => (
  <IconAvatar
    Icon={OrvadoColor}
    aria-label={TITLE}
    background="#111111"
    color="#ffffff"
    iconMultiple={0.75}
    {...rest}
  />
));

type OrvadoCombineProps = Omit<IconCombineProps, 'Icon' | 'Text'> & {
  type?: 'color' | 'mono';
};

const OrvadoCombine = memo<OrvadoCombineProps>(({ type = 'color', ...rest }) => (
  <IconCombine
    Icon={type === 'color' ? OrvadoColor : OrvadoMono}
    aria-label={TITLE}
    extra={TITLE}
    extraStyle={{ fontWeight: 600 }}
    showText={false}
    spaceMultiple={0.35}
    {...rest}
  />
));

type OrvadoCompoundedIcon = FC<OrvadoSvgProps & any> & {
  Avatar: typeof OrvadoAvatar;
  Color: typeof OrvadoColor;
  Combine: typeof OrvadoCombine;
  colorPrimary: string;
  title: string;
};

export const OrvadoIcon = Object.assign(OrvadoMono, {
  Avatar: OrvadoAvatar,
  Color: OrvadoColor,
  Combine: OrvadoCombine,
  colorPrimary: '#7a4dff',
  title: TITLE,
}) as OrvadoCompoundedIcon;
