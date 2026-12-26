import { cssVar, Flexbox, Text } from '@lobehub/ui';
import type { ReactNode } from 'react';

interface SkillNameProps {
  name: string;
  /** In place of the name on the second line. */
  secondary?: ReactNode;
  size?: 'large' | 'normal';
  title: string;
}

/** A skill as people call it, over the name agents use; one line when they are the same. */
const SkillName = ({ name, secondary, size, title }: SkillNameProps) => {
  const second = secondary ?? (title === name ? undefined : name);
  return (
    <Flexbox flex={1} style={{ minWidth: 0 }}>
      <Text ellipsis fontSize={size === 'large' ? 16 : 14} title={title} weight={600}>
        {title}
      </Text>
      {second && (
        <Text
          ellipsis
          fontSize={12}
          style={secondary ? undefined : { fontFamily: cssVar.fontFamilyCode }}
          type={'secondary'}
        >
          {second}
        </Text>
      )}
    </Flexbox>
  );
};

SkillName.displayName = 'SkillName';

export default SkillName;
