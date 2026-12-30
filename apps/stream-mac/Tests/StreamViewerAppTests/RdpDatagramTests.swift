import CRdp
import Darwin
import Testing

private func pair(_ type: Int32) -> (Int32, Int32) {
  var fds: [Int32] = [-1, -1]
  precondition(socketpair(AF_UNIX, type, 0, &fds) == 0)
  return (fds[0], fds[1])
}

@Test func rdpOffersUdpOnlyWithADatagramSocketAndHandsItOverOnce() throws {
  let (client, server) = pair(SOCK_STREAM)
  defer { close(client); close(server) }
  let rdp = try #require(lh_rdp_new(client, lh_rdp_callbacks()))
  defer { lh_rdp_free(rdp) }
  #expect(!lh_rdp_offers_udp(rdp), "TCP only unless the app gives a datagram path")
  #expect(lh_rdp_take_datagram(rdp) == -1)
  #expect(!lh_rdp_udp_ready(rdp), "no tunnel before a connection")
  #expect(!lh_rdp_ended_by_udp(rdp))

  let (ours, theirs) = pair(SOCK_DGRAM)
  defer { close(theirs) }
  lh_rdp_set_datagram(rdp, ours)
  #expect(lh_rdp_offers_udp(rdp))
  #expect(lh_rdp_take_datagram(rdp) == ours)
  #expect(lh_rdp_take_datagram(rdp) == -1, "multitransport gets it once; a second request is declined")
  close(ours)
  lh_rdp_set_datagram(rdp, -1)
  #expect(!lh_rdp_offers_udp(rdp))
}

@Test func anUntakenDatagramSocketIsClosedWithTheConnection() throws {
  let (client, server) = pair(SOCK_STREAM)
  defer { close(client); close(server) }
  let rdp = try #require(lh_rdp_new(client, lh_rdp_callbacks()))
  let (ours, theirs) = pair(SOCK_DGRAM)
  defer { close(theirs) }
  lh_rdp_set_datagram(rdp, ours)
  lh_rdp_free(rdp)
  #expect(fcntl(ours, F_GETFD) == -1, "closed, not leaked")
}
