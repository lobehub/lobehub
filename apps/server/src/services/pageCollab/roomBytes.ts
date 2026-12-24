/**
 * Room bytes a Loro room holds per byte of the page's editor JSON (measured
 * 0.59–0.63 on real pages, locally and on the platform).
 */
export const ROOM_BYTES_PER_BODY_BYTE = 0.62;

/**
 * The Loro room cap assumed when the room does not send its own
 * (`X-Room-Cap-Bytes`): the key-path cap. The room still refuses past its real cap.
 */
export const DEFAULT_ROOM_CAP_BYTES = 5 * 1024 * 1024;
