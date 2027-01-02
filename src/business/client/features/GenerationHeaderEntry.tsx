export interface GenerationHeaderEntryProps {
  /** Which generation workspace is open. */
  type: 'image' | 'music' | 'video';
}

/**
 * Rendered in the image / video / music workspace sidebar header, under the built-in
 * actions. The open-source build keeps this slot empty; downstream builds can override the
 * module via their own `@/business/...` mapping to add an entry here.
 */
const GenerationHeaderEntry = (_props: GenerationHeaderEntryProps) => null;

export default GenerationHeaderEntry;
