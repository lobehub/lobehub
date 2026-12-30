#include <gtest/gtest.h>

#include "common/Crypto.h"

using namespace lobe::crypto;

// RFC 4231 test case 2.
TEST(Crypto, HmacSha256MatchesTheRfcVector) {
  Bytes key{'J', 'e', 'f', 'e'};
  EXPECT_EQ(Hex(HmacSha256(key, "what do ya want for nothing?")),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
}

TEST(Crypto, Sha256AndHex) {
  EXPECT_EQ(Hex(Sha256("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  EXPECT_EQ(FromHex("00ff10"), (Bytes{0x00, 0xff, 0x10}));
  EXPECT_FALSE(FromHex("0g"));
  EXPECT_FALSE(FromHex("abc"));
  EXPECT_TRUE(SameBytes("abc", "abc"));
  EXPECT_FALSE(SameBytes("abc", "abd"));
  EXPECT_FALSE(SameBytes("abc", "ab"));
  EXPECT_EQ(Random(32).size(), 32u);
}

// RFC 8032 test 1: the empty message.
TEST(Crypto, Ed25519MatchesTheRfcVector) {
  auto seed = *FromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
  auto publicKey = *FromHex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
  auto signature = SignEd25519(seed, "");
  ASSERT_TRUE(signature);
  EXPECT_EQ(Hex(*signature),
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
  EXPECT_TRUE(VerifyEd25519(publicKey, "", *signature));
}

TEST(Crypto, Ed25519RefusesATamperedFileOrAnotherKey) {
  auto pair = GenerateEd25519();
  ASSERT_EQ(pair.publicKey.size(), 32u);
  auto signature = SignEd25519(pair.privateKey, "program bytes");
  ASSERT_TRUE(signature);
  EXPECT_TRUE(VerifyEd25519(pair.publicKey, "program bytes", *signature));
  EXPECT_FALSE(VerifyEd25519(pair.publicKey, "program bytez", *signature));
  EXPECT_FALSE(VerifyEd25519(GenerateEd25519().publicKey, "program bytes", *signature));
  EXPECT_FALSE(VerifyEd25519(pair.publicKey, "program bytes", Bytes(64, 0)));
}
