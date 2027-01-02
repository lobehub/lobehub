import Foundation

/// LobeHub's consent panel as the app wants it drawn, every string already in LobeHub's language
/// (protocol.ts consentPanelSchema). The app decides what it says and what the answer means; the
/// helper only draws it and reports what was pressed.
public struct ConsentPanelContent: Codable, Equatable, Sendable {
  public struct Action: Codable, Equatable, Sendable {
    /// `allow`, `always` or `deny`.
    public var choice: String
    public var label: String
    /// `primary`, `secondary` or `quiet`.
    public var tone: String
  }

  public struct Note: Codable, Equatable, Sendable {
    public var body: String
    public var title: String
    /// `info` or `warning`.
    public var tone: String
  }

  public var actions: [Action]
  /// The six digits as two groups of three, when there are digits to compare.
  public var code: String?
  public var codeQuestion: String?
  public var detail: String
  /// Epoch milliseconds at which the app declines the request.
  public var expiresAt: Double
  public var eyebrow: String
  public var eyebrowTone: String?
  /// This device's icon: `laptop`, `monitor` or `smartphone`.
  public var here: String
  public var message: String
  public var note: Note?
  public var platform: String
  /// "{s}" stands for the seconds left.
  public var timer: String
  public var viewerChanged: Bool
  public var windowTitle: String
}

/// What the app asks of the consent panels.
public enum ConsentPanelCommand: Equatable, Sendable {
  case show(requestId: Int, content: ConsentPanelContent)
  case dismiss(requestId: Int)
  /// The app left: nobody would hear an answer.
  case dismissAll
}
