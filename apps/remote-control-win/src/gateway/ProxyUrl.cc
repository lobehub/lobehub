#include <algorithm>
#include <cctype>
#include <string>

#include "gateway/WebSocket.h"

namespace lobe::gateway {

namespace {

std::string PercentDecoded(const std::string &text) {
  std::string out;
  for (size_t i = 0; i < text.size(); i++) {
    if (text[i] == '%' && i + 2 < text.size() && std::isxdigit(static_cast<unsigned char>(text[i + 1])) &&
        std::isxdigit(static_cast<unsigned char>(text[i + 2]))) {
      out.push_back(static_cast<char>(std::stoi(text.substr(i + 1, 2), nullptr, 16)));
      i += 2;
    } else {
      out.push_back(text[i]);
    }
  }
  return out;
}

}  // namespace

std::optional<NamedProxy> ParseProxy(const std::string &url) {
  size_t schemeEnd = url.find("://");
  if (schemeEnd == std::string::npos) return std::nullopt;
  std::string scheme = url.substr(0, schemeEnd);
  std::transform(scheme.begin(), scheme.end(), scheme.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (scheme != "http" && scheme != "https") return std::nullopt;
  std::string rest = url.substr(schemeEnd + 3);
  rest = rest.substr(0, rest.find_first_of("/?#"));
  NamedProxy proxy;
  if (size_t at = rest.rfind('@'); at != std::string::npos) {
    std::string credentials = rest.substr(0, at);
    rest = rest.substr(at + 1);
    size_t colon = credentials.find(':');
    proxy.username = PercentDecoded(credentials.substr(0, colon));
    if (colon != std::string::npos) proxy.password = PercentDecoded(credentials.substr(colon + 1));
  }
  if (rest.empty() || rest.front() == ':') return std::nullopt;
  proxy.server = rest;
  return proxy;
}

}  // namespace lobe::gateway
