import Foundation
import SystemConfiguration

/// Match only local ICE addresses. An srflx or relay address has no corresponding local NIC.
public struct StreamInterfaces: Sendable {
  private var names: [String: String] = [:]

  init(names: [String: String]) { self.names = names }

  public init() {
    var list: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&list) == 0, let list else { return }
    defer { freeifaddrs(list) }
    var types: [String: String] = [:]
    for interface in SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] ?? [] {
      guard let name = SCNetworkInterfaceGetBSDName(interface) as String?,
            let type = SCNetworkInterfaceGetInterfaceType(interface) else { continue }
      if type == kSCNetworkInterfaceTypeEthernet { types[name] = "Ethernet" }
      if type == kSCNetworkInterfaceTypeIEEE80211 { types[name] = "Wi-Fi" }
    }
    for item in sequence(first: list, next: { $0.pointee.ifa_next }) {
      guard let address = item.pointee.ifa_addr,
            [AF_INET, AF_INET6].contains(Int32(address.pointee.sa_family)) else { continue }
      var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      guard getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count),
                        nil, 0, NI_NUMERICHOST) == 0 else { continue }
      let name = String(cString: item.pointee.ifa_name)
      let ip = host.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
      names[ip] = types[name]
    }
  }

  public subscript(address: String) -> String? { names[address] }

  /// Advertise a preference, never bind the socket or remove a fallback. libjuice uses the
  /// low 13 bits of the local preference for UDP (family and enumeration order). Set a higher
  /// bit for wired LAN hosts, preserving the type, component and ordering within each medium.
  public func preferEthernet(candidate: String) -> String {
    guard names.values.contains("Wi-Fi"),
          candidate.hasPrefix("candidate:") || candidate.hasPrefix("a=candidate:") else { return candidate }
    var fields = candidate.components(separatedBy: " ")
    guard fields.count >= 8, fields[2].lowercased() == "udp", fields[6] == "typ", fields[7] == "host",
          let priority = UInt32(fields[3]), names[fields[4]] == "Ethernet", LinkClass.isPrivate(fields[4])
    else { return candidate }
    fields[3] = String(priority | (1 << 23))
    return fields.joined(separator: " ")
  }

  public func preferEthernet(sdp: String) -> String {
    guard sdp.contains("a=candidate:") else { return sdp }
    let separator = sdp.contains("\r\n") ? "\r\n" : "\n"
    return sdp.components(separatedBy: separator).map(preferEthernet(candidate:)).joined(separator: separator)
  }
}
