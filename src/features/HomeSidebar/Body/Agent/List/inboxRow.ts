import { INBOX_SESSION_ID } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';

const isInboxRow = (item: Pick<SidebarAgentItem, 'slug'>) => item.slug === INBOX_SESSION_ID;

/**
 * Cut a recency-sorted list to one page. Lobe AI (the inbox) sorts like any
 * Agent, but its row is rarely updated and would sink below the cut and vanish
 * from the sidebar. When it falls outside the page it takes the page's last
 * slot, so the page keeps its size and Lobe AI stays reachable.
 */
export const pageWithInbox = (list: SidebarAgentItem[], size: number): SidebarAgentItem[] => {
  const page = list.slice(0, size);
  if (size <= 0 || page.some(isInboxRow)) return page;

  const inbox = list.find(isInboxRow);
  if (!inbox) return page;

  return [...page.slice(0, -1), inbox];
};
