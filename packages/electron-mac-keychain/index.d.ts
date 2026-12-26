/** The shared keychain access group carrying the device-secret identity seed. */
export declare const ACCESS_GROUP: string;

/** Whether the shared keychain is usable on this build (a signed macOS desktop). */
export declare function isAvailable(): boolean;

/** The shared identity seed, or null when none is stored yet or the read failed. */
export declare function readSeed(): Buffer | null;

/**
 * Store the seed only if the group has none yet; never overwrites. Returns
 * whether this call created it (race-safe for first-run create).
 */
export declare function addSeed(seed: Uint8Array): boolean;

/** Replace the stored seed (identity rotation). Returns whether it was saved. */
export declare function writeSeed(seed: Uint8Array): boolean;

/** Remove the shared identity seed (identity rotation). */
export declare function deleteSeed(): boolean;
