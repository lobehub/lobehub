import type { PortalImpl } from '../type';
import Body from './Body';
import Header from './Header';
import Title from './Title';
import { useSkillDetailMoreMenu } from './useMoreMenu';
import Wrapper from './Wrapper';

export const SkillDetail: PortalImpl = {
  Body,
  Header,
  Title,
  useMoreMenu: useSkillDetailMoreMenu,
  Wrapper,
};
