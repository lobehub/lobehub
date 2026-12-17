import { ragService } from '@/services/rag';
import { type StoreSetter } from '@/store/types';

import { type FileStore } from '../../store';

type Setter = StoreSetter<FileStore>;
export const createFileChunkSlice = (set: Setter, get: () => FileStore, _api?: unknown) =>
  new FileChunkActionImpl(set, get, _api);

export class FileChunkActionImpl {
  readonly #set: Setter;
  #searchRequest = 0;

  constructor(set: Setter, get: () => FileStore, _api?: unknown) {
    void _api;
    this.#set = set;
    void get;
  }

  closeChunkDrawer = (): void => {
    this.#searchRequest++;
    this.#set({
      chunkDetailId: null,
      isSimilaritySearch: false,
      isSimilaritySearching: false,
      similaritySearchChunks: [],
    });
  };

  highlightChunks = (ids: string[]): void => {
    this.#set({ highlightChunkIds: ids });
  };

  openChunkDrawer = (id: string): void => {
    this.#set({ chunkDetailId: id });
  };

  semanticSearch = async (text: string, fileId: string): Promise<void> => {
    const request = ++this.#searchRequest;
    const query = text.trim();
    if (!query) {
      this.#set({
        isSimilaritySearch: false,
        isSimilaritySearching: false,
        similaritySearchChunks: [],
      });
      return;
    }
    this.#set({ isSimilaritySearch: true, isSimilaritySearching: true });
    try {
      const data = await ragService.semanticSearch(query, [fileId]);
      if (request !== this.#searchRequest) return;
      this.#set({ isSimilaritySearching: false, similaritySearchChunks: data });
    } catch (error) {
      if (request !== this.#searchRequest) return;
      this.#set({ isSimilaritySearch: false, isSimilaritySearching: false });
      throw error;
    }
  };
}

export type FileChunkAction = Pick<FileChunkActionImpl, keyof FileChunkActionImpl>;
