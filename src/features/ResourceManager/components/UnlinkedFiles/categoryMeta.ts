import {
  FileTextIcon,
  ImageIcon,
  type LucideIcon,
  MicIcon,
  Share2Icon,
  WrenchIcon,
} from 'lucide-react';

import type { OrphanedFileCategory } from './useOrphanedFiles';

/** Display order: the categories users recognize first. */
export const ORPHANED_CATEGORY_ORDER: OrphanedFileCategory[] = [
  'generation',
  'agentDocument',
  'toolResult',
  'meeting',
  'agentShare',
];

export const ORPHANED_CATEGORY_ICONS: Record<OrphanedFileCategory, LucideIcon> = {
  agentDocument: FileTextIcon,
  agentShare: Share2Icon,
  generation: ImageIcon,
  meeting: MicIcon,
  toolResult: WrenchIcon,
};
