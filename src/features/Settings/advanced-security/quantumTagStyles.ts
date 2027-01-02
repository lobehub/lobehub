/** In the order they are offered. The names are stored, so keep the ones that exist. */
export const QUANTUM_TAG_STYLES = [
  'black-gold',
  'aurora',
  'gradient-text',
  'indigo',
  'holographic',
  'glass',
  'titanium',
  'badge',
  'lattice',
  'contrast',
  'seal',
  'plain',
] as const;

export type QuantumTagStyle = (typeof QUANTUM_TAG_STYLES)[number];

export const DEFAULT_QUANTUM_TAG_STYLE: QuantumTagStyle = 'black-gold';

/** The default, too, for a style that only a newer app knows. */
export const toQuantumTagStyle = (name?: string): QuantumTagStyle =>
  QUANTUM_TAG_STYLES.find((style) => style === name) ?? DEFAULT_QUANTUM_TAG_STYLE;
