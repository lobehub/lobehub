import type { artboardService } from '@/services/artboard';

/** One row of the Docs artboard list, as the server returns it. */
export type ArtboardListItem = Awaited<ReturnType<typeof artboardService.listRecent>>[number];
