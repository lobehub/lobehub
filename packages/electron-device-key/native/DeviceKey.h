#pragma once

#include <cstdint>
#include <string>
#include <vector>

// What each platform implements. Every function runs on a worker thread and touches no JS.
namespace device_key {

using Bytes = std::vector<uint8_t>;

struct Result {
  // Empty on success, else one of NOT_FOUND, NOT_ENTITLED, LOCKED, UNSUPPORTED, FAILED.
  std::string code;
  // For logs; never holds key material.
  std::string message;
  Bytes data;

  static Result Ok(Bytes data = {}) { return {"", "", std::move(data)}; }
  static Result Error(std::string code, std::string message) {
    return {std::move(code), std::move(message), {}};
  }
  static Result Unsupported() { return Error("UNSUPPORTED", "Not available on this platform"); }
};

Result CreateKey(const std::string &backend, const std::string &keyId);
Result SignDigest(const std::string &backend, const std::string &keyId, const Bytes &digest);
// Keys to decrypt with. `Agree` takes a point of P-256 and returns the SHA-256 of the shared secret,
// or takes a ciphertext of ML-KEM and returns the secret in it. DeleteKey deletes them too.
Result CreateAgreementKey(const std::string &backend, const std::string &keyId);
Result Agree(const std::string &backend, const std::string &keyId, const Bytes &peer);
Result DeleteKey(const std::string &backend, const std::string &keyId);

Result ReadSecret(const std::string &keyId);
Result WriteSecret(const std::string &keyId, const std::string &secret);
Result DeleteSecret(const std::string &keyId);

}  // namespace device_key
