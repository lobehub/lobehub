#pragma once

#include <filesystem>
#include <map>
#include <string>

namespace lobe::stream {

// Grants whose guest the person at this PC disconnected, kept in a file so that a publisher started
// anew (an update, a crash) still turns them away. Not thread-safe.
class RefusedGrants {
 public:
  // An empty path keeps them in memory only.
  explicit RefusedGrants(std::filesystem::path file) : file_(std::move(file)) {}

  // False when it could not be saved; it is refused for as long as this runs all the same.
  bool Add(const std::string &grantId, double nowMs);
  bool Contains(const std::string &grantId, double nowMs);

 private:
  void Load(double nowMs);

  std::filesystem::path file_;
  // By grant, when it was refused (milliseconds since 1970).
  std::map<std::string, double> refused_;
};

}  // namespace lobe::stream
