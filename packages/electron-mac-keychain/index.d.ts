export type SharedSeed =
  | { seed: Buffer; state: 'found' }
  /** This build may use the group, and no identity is stored yet. */
  | { state: 'empty' }
  /** Not macOS, or this build is not signed for the group: use per-app storage. */
  | { state: 'unavailable' };

/** Read the shared identity seed. Throws when the keychain fails for any other reason. */
export declare function readSeed(): SharedSeed;

/** Store the seed unless one exists already; never overwrites. Throws when it was not stored. */
export declare function addSeed(seed: Uint8Array): void;

/** Replace the stored seed (identity rotation). Throws when it was not stored. */
export declare function writeSeed(seed: Uint8Array): void;
