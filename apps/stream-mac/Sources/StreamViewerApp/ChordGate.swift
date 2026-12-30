import Foundation
import StreamProtocol

/// The outline mode's gesture (design "整屏模式和弹出"): ⌥ and ⌘ held alone for 0.3 s, and it lasts
/// while they are held: letting go of either ends it. Until it fires the two keys are held back from
/// the other Mac; any other key first lets them through, so ⌥⌘X still reaches it whole. Once the
/// chord fires, their key ups are not sent either (their downs never were).
/// Pure: the caller hands in key events and a way to run something later.
public final class ChordGate {
  public static let hold: TimeInterval = 0.3
  static let option: Set<String> = ["AltLeft", "AltRight"]
  static let command: Set<String> = ["MetaLeft", "MetaRight"]

  public var onForward: ((String, PressPhase) -> Void)?
  public var onChord: (() -> Void)?
  /// The chord's keys let go, or the view lost the keyboard while they were held.
  public var onChordEnd: (() -> Void)?

  private let after: (TimeInterval, @escaping () -> Void) -> Void
  private var held: [String] = []
  private var down: Set<String> = []
  private var swallowed: Set<String> = []
  private var generation = 0
  private var chordHeld = false

  public init(after: @escaping (TimeInterval, @escaping () -> Void) -> Void = { delay, work in
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }) {
    self.after = after
  }

  public func key(_ code: String, _ phase: PressPhase) {
    let chordKey = Self.option.contains(code) || Self.command.contains(code)
    switch phase {
    case .down:
      if chordKey, other.isEmpty {
        down.insert(code)
        held.append(code)
        armIfReady()
        return
      }
      flush()
      if chordKey { down.insert(code) }
      onForward?(code, .down)
    case .up:
      if swallowed.remove(code) != nil {
        down.remove(code)
        endChord()
        return
      }
      if let index = held.firstIndex(of: code) {
        // Let go before the chord: the press was a plain tap, and the other Mac gets it.
        held.remove(at: index)
        generation += 1
        onForward?(code, .down)
        onForward?(code, .up)
        down.remove(code)
        return
      }
      down.remove(code)
      onForward?(code, .up)
    }
  }

  /// The view lost the keyboard: whatever was held is forgotten (its key ups go elsewhere).
  public func reset() {
    generation += 1
    held = []
    down = []
    swallowed = []
    endChord()
  }

  private func endChord() {
    guard chordHeld else { return }
    chordHeld = false
    onChordEnd?()
  }

  /// A click or scroll is coming: held ⌥ / ⌘ go first, so ⌘-click arrives as one.
  public func pointerPressed() { flush() }

  /// Keys down that are not ⌥ or ⌘.
  private var other: Set<String> { down.subtracting(Self.option).subtracting(Self.command) }

  private func armIfReady() {
    let keys = Set(held)
    guard !keys.isDisjoint(with: Self.option), !keys.isDisjoint(with: Self.command) else { return }
    generation += 1
    let armed = generation
    after(Self.hold) { [weak self] in
      guard let self, armed == self.generation, !self.held.isEmpty else { return }
      self.swallowed.formUnion(self.held)
      self.held = []
      self.chordHeld = true
      self.onChord?()
    }
  }

  private func flush() {
    generation += 1
    for code in held { onForward?(code, .down) }
    held = []
  }
}
