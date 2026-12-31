#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace lobe::crypto {

using Bytes = std::vector<uint8_t>;

std::string Hex(const Bytes &bytes);
std::optional<Bytes> FromHex(std::string_view hex);
Bytes Random(size_t size);
// Compares without stopping at the first difference.
bool SameBytes(std::string_view a, std::string_view b);

Bytes Sha256(std::string_view data);
Bytes HmacSha256(const Bytes &key, std::string_view message);

struct KeyPair {
  Bytes publicKey;   // 32 bytes
  Bytes privateKey;  // the 32-byte seed
};
KeyPair GenerateEd25519();
std::optional<Bytes> SignEd25519(const Bytes &privateKey, std::string_view data);
bool VerifyEd25519(const Bytes &publicKey, std::string_view data, const Bytes &signature);

}  // namespace lobe::crypto
