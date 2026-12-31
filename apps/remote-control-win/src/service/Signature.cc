#include "service/Signature.h"

#include <windows.h>

#include <fstream>
#include <sstream>
#include <vector>

namespace lobe::service {
namespace {

std::optional<std::string> ReadAll(const std::filesystem::path &file) {
  std::ifstream in(file, std::ios::binary);
  if (!in) return std::nullopt;
  std::stringstream text;
  text << in.rdbuf();
  return text.str();
}

std::vector<int> Parts(const std::string &version) {
  std::vector<int> parts;
  std::stringstream in(version);
  for (std::string part; std::getline(in, part, '.');) {
    try {
      parts.push_back(std::stoi(part));
    } catch (...) {
      parts.push_back(0);
    }
  }
  return parts;
}

}  // namespace

std::filesystem::path SignatureOf(const std::filesystem::path &file) {
  auto signature = file;
  signature += L".sig";
  return signature;
}

bool VerifyFile(const std::filesystem::path &file, const crypto::Bytes &publicKey) {
  auto data = ReadAll(file);
  auto signature = ReadAll(SignatureOf(file));
  if (!data || !signature || signature->size() != 64) return false;
  return crypto::VerifyEd25519(publicKey, *data, crypto::Bytes(signature->begin(), signature->end()));
}

bool SignFile(const std::filesystem::path &file, const crypto::Bytes &privateKey) {
  auto data = ReadAll(file);
  if (!data) return false;
  auto signature = crypto::SignEd25519(privateKey, *data);
  if (!signature) return false;
  std::ofstream out(SignatureOf(file), std::ios::binary | std::ios::trunc);
  out.write(reinterpret_cast<const char *>(signature->data()), static_cast<std::streamsize>(signature->size()));
  return static_cast<bool>(out);
}

std::optional<std::string> FileVersion(const std::filesystem::path &file) {
  DWORD handle = 0;
  DWORD size = GetFileVersionInfoSizeW(file.c_str(), &handle);
  if (!size) return std::nullopt;
  std::vector<BYTE> buffer(size);
  if (!GetFileVersionInfoW(file.c_str(), 0, size, buffer.data())) return std::nullopt;
  VS_FIXEDFILEINFO *info = nullptr;
  UINT length = 0;
  if (!VerQueryValueW(buffer.data(), L"\\", reinterpret_cast<void **>(&info), &length) || !info) return std::nullopt;
  return std::to_string(HIWORD(info->dwFileVersionMS)) + "." + std::to_string(LOWORD(info->dwFileVersionMS)) + "." +
         std::to_string(HIWORD(info->dwFileVersionLS)) + "." + std::to_string(LOWORD(info->dwFileVersionLS));
}

bool IsNewer(const std::string &candidate, const std::string &installed) {
  auto a = Parts(candidate), b = Parts(installed);
  size_t count = std::max(a.size(), b.size());
  a.resize(count, 0);
  b.resize(count, 0);
  return a > b;
}

}  // namespace lobe::service
