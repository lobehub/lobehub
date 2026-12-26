/** A browser or phone paired with this device for one-time secrets, as Settings lists it. */
export interface DeviceSecretPairedClient {
  /** Fingerprint of the client key, to tell two unnamed clients apart. */
  fingerprint: string;
  name?: string;
  pairedAt?: number;
  publicKey: string;
}

/** What Settings → One-time secrets shows about this device. */
export interface DeviceSecretSettings {
  /** The identity fingerprint in the groups a person compares; the card shows the same. */
  identityCode: string;
  pairedClients: DeviceSecretPairedClient[];
}
