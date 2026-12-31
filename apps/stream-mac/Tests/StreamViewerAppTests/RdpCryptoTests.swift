import CRdp
import Foundation
import Testing

struct RdpCryptoTests {
  // Windows' sign-in needs MD4 and RC4. A signed app cannot load OpenSSL's legacy module (and a
  // user's Mac has none), so FreeRDP must work without it: point OpenSSL at no modules at all.
  @Test func signsInWithoutOpenSslsLegacyModule() {
    setenv("OPENSSL_MODULES", "/nonexistent", 1)
    setenv("OPENSSL_CONF", "/nonexistent", 1)
    #expect(lh_rdp_crypto_ready())
  }
}
