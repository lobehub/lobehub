/** Commands the main process sends to the stream host utility process over its parentPort. */
export type HostCommand =
  { type: 'attach-viewer' } | { type: 'start-loopback'; udid: string } | { type: 'stop' };
