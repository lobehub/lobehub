import { type NavItem } from '@/hooks/useNavLayout';

// Rows shown under the workspace header, in this order. Search sits right
// below Home as a regular row; the header's top-right slot belongs to the
// notification inbox.
const ROW_ORDER = ['home', 'search'];

export const resolveHeaderItems = (items: NavItem[]) => {
  const visible = items.filter((item) => !item.hidden);

  return {
    rows: ROW_ORDER.map((key) => visible.find((item) => item.key === key)).filter(
      (item): item is NavItem => !!item,
    ),
  };
};
