import { type NavItem } from '@/hooks/useNavLayout';

// Home is the only row under the workspace header. Search sits in the header's
// top-right slot, to the right of the notification inbox.
const ROW_KEYS = new Set(['home']);

export const resolveHeaderItems = (items: NavItem[]) => {
  const visible = items.filter((item) => !item.hidden);

  return {
    rows: visible.filter((item) => ROW_KEYS.has(item.key)),
    search: visible.find((item) => item.key === 'search'),
  };
};
