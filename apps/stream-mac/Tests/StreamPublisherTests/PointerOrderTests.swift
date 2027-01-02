import Testing
@testable import StreamPublisher

@Test func aMoveOlderThanWhatWasAppliedIsDropped() {
  var order = PointerOrder()
  let first = order.acceptMove(1)
  order.applied(3) // the "up" that ended the gesture
  let late = order.acceptMove(2) // must not land after it
  let next = order.acceptMove(4)
  let again = order.acceptMove(4) // nor twice
  #expect([first, late, next, again] == [true, false, true, false])
}

@Test func theReliableChannelIsAlwaysAppliedAndNeverMovesTheMarkBack() {
  var order = PointerOrder()
  let first = order.acceptMove(5)
  order.applied(2)
  let behind = order.acceptMove(4)
  let ahead = order.acceptMove(6)
  #expect([first, behind, ahead] == [true, false, true])
}
