import type { BuiltinManifestResolver } from '@lobechat/types';

import { AgentDocumentsManifest } from '../manifest';
import { LibraryManifest } from './manifest';

/** One tool for every library when the run merges them; the documents tool on its own otherwise. */
export const resolveAgentDocumentsManifest: BuiltinManifestResolver = ({ libraryToolsMerged }) =>
  libraryToolsMerged ? LibraryManifest : AgentDocumentsManifest;
