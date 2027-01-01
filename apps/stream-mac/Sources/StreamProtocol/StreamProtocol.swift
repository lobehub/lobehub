/// The wire protocol the stream's DataChannels speak, mirrored from
/// `packages/electron-client-ipc/src/streaming/protocol.ts`, which stays the source of truth.
public enum StreamProtocol {
  /// Sent in the viewer's hello; equal to `STREAM_PROTOCOL_VERSION` in protocol.ts.
  public static let version = 1
}
