'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type FC } from 'react';
import { Outlet } from 'react-router';

import SkillSidebar from '@/features/SkillCenter/Sidebar';
import { sx } from '@/styles/sx';

const styles = stylex.create({
  main: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: cssVar.colorBgContainer,
  },
});

/** Everything about skills: the library, each agent'"'"'s, installing and syncing. */
const SkillsLayout: FC = () => (
  <>
    <SkillSidebar />
    <Flexbox {...sx(styles.main)} flex={1} height={'100%'}>
      <Outlet />
    </Flexbox>
  </>
);

export default SkillsLayout;
