import Testing
@testable import StreamViewerApp

struct RdpFailureTests {
  @Test func tellsAWrongPasswordFromALockedAccountAndOtherFailures() {
    #expect(RdpFailure.from(code: 0x0002_0014, name: "ERRCONNECT_LOGON_FAILURE") == .password)
    #expect(RdpFailure.from(code: 0x0002_0015, name: "ERRCONNECT_WRONG_PASSWORD") == .password)
    #expect(RdpFailure.from(code: 0x0002_0018, name: "ERRCONNECT_ACCOUNT_LOCKED_OUT") == .account)
    #expect(RdpFailure.from(code: 0x0002_001A, name: "ERRCONNECT_LOGON_TYPE_NOT_GRANTED") == .account)
    #expect(RdpFailure.from(code: 0x0002_0008, name: "ERRCONNECT_TLS_CONNECT_FAILED") == .certificate)
    #expect(RdpFailure.from(code: 0x0002_000D, name: "ERRCONNECT_CONNECT_TRANSPORT_FAILED") == .other("ERRCONNECT_CONNECT_TRANSPORT_FAILED"))
    #expect(RdpFailure.from(code: 0x0001_0001, name: "ERRINFO_X") == .other("ERRINFO_X"))
  }
}
