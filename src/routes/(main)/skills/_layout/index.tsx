'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type FC } from 'react';
import { Outlet } from 'react-router';

import AgentOwnedSkillSidebar from '@/features/AgentOwnedSkillModal/Sidebar';
import { sx } from '@/styles/sx';

const styles = stylex.create({
  main: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: cssVar.colorBgContainer,
  },
});

/** Skill pages (`/skills/:id`) keep the full skill list in the sidebar. */
const SkillsLayout: FC = () => (
  <>
    <AgentOwnedSkillSidebar />
    <Flexbox {...sx(styles.main)} flex={1} height={'100%'}>
      <Outlet />
    </Flexbox>
  </>
);

export default SkillsLayout;
