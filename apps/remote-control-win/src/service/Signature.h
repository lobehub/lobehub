#pragma once

#include <filesystem>
#include <optional>
#include <string>

#include "common/Crypto.h"

namespace lobe::service {

// A program file is trusted when <file>.sig holds a 64-byte Ed25519 signature of its bytes under
// the key built into this program. Windows code signing is not used yet; this is what the service
// checks before it runs a publisher.
bool VerifyFile(const std::filesystem::path &file, const crypto::Bytes &publicKey);
bool SignFile(const std::filesystem::path &file, const crypto::Bytes &privateKey);
std::filesystem::path SignatureOf(const std::filesystem::path &file);

// The file version from its version resource, as "major.minor.patch.build".
std::optional<std::string> FileVersion(const std::filesystem::path &file);
// Whether dotted version `candidate` is greater than `installed`.
bool IsNewer(const std::string &candidate, const std::string &installed);

}  // namespace lobe::service
