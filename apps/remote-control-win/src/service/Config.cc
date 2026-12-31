#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <shlobj.h>

#include <fstream>
#include <nlohmann/json.hpp>
#include <sstream>

#include "service/Install.h"

namespace lobe::service {

using nlohmann::json;

std::wstring Wide(const std::string &text) {
  if (text.empty()) return {};
  int size = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
  std::wstring out(size, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size);
  return out;
}

std::string Narrow(const std::wstring &text) {
  if (text.empty()) return {};
  int size = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr);
  std::string out(size, '\0');
  WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size, nullptr, nullptr);
  return out;
}

namespace {

std::filesystem::path KnownFolder(REFKNOWNFOLDERID id) {
  PWSTR path = nullptr;
  std::filesystem::path out;
  if (SUCCEEDED(SHGetKnownFolderPath(id, 0, nullptr, &path))) out = path;
  CoTaskMemFree(path);
  return out;
}

bool ValidSid(const std::wstring &sid) {
  PSID parsed = nullptr;
  if (!ConvertStringSidToSidW(sid.c_str(), &parsed)) return false;
  LocalFree(parsed);
  return true;
}

bool ValidSecret(const std::string &hex) {
  return hex.size() == 64 && hex.find_first_not_of("0123456789abcdef") == std::string::npos;
}

std::string Field(const json &value, const char *key) {
  auto it = value.find(key);
  return it != value.end() && it->is_string() ? it->get<std::string>() : std::string();
}

// Protected DACL: SYSTEM and Administrators (the elevated installer runs as one, and an
// administrator could take ownership anyway); ordinary users, the one who turned it on included,
// cannot read the pipe secret.
bool SystemOnly(const std::filesystem::path &path) {
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(kConfigSddl, SDDL_REVISION_1, &descriptor, nullptr)) return false;
  BOOL present = FALSE, defaulted = FALSE;
  PACL dacl = nullptr;
  GetSecurityDescriptorDacl(descriptor, &present, &dacl, &defaulted);
  DWORD result = SetNamedSecurityInfoW(const_cast<wchar_t *>(path.c_str()), SE_FILE_OBJECT,
                                       DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, nullptr, nullptr, dacl, nullptr);
  LocalFree(descriptor);
  return result == ERROR_SUCCESS;
}

}  // namespace

std::filesystem::path InstallDir() { return KnownFolder(FOLDERID_ProgramFiles) / L"LobeHub Remote Control"; }
std::filesystem::path ServiceProgram() { return InstallDir() / L"service" / kProgramName; }
std::filesystem::path PublisherProgram() { return InstallDir() / L"publisher" / kProgramName; }
std::filesystem::path DataDir() { return KnownFolder(FOLDERID_ProgramData) / L"LobeHub Remote Control"; }
std::filesystem::path ConfigFile() { return DataDir() / L"config.json"; }

std::optional<InstallConfig> ParseConfig(const std::string &text) {
  json value = json::parse(text, nullptr, false);
  if (value.is_discarded() || !value.is_object()) return std::nullopt;
  InstallConfig config;
  config.userSid = Wide(Field(value, "userSid"));
  config.userId = Field(value, "userId");
  config.serverUrl = Field(value, "serverUrl");
  config.gatewayUrl = Field(value, "gatewayUrl");
  config.pipeSecret = Field(value, "pipeSecret");
  config.appDir = Wide(Field(value, "appDir"));
  config.connectionId = Field(value, "connectionId");
  config.enabled = value.value("enabled", true);
  if (auto args = Field(value, "publisherArgs"); !args.empty()) config.publisherArgs = args;
  if (!ValidSid(config.userSid) || config.userId.empty() || config.serverUrl.empty() || config.gatewayUrl.empty() ||
      !ValidSecret(config.pipeSecret))
    return std::nullopt;
  return config;
}

std::string SerializeConfig(const InstallConfig &config) {
  return json{{"userSid", Narrow(config.userSid)},     {"userId", config.userId},
              {"serverUrl", config.serverUrl},         {"gatewayUrl", config.gatewayUrl},
              {"pipeSecret", config.pipeSecret},
              {"appDir", Narrow(config.appDir)},       {"connectionId", config.connectionId},
              {"enabled", config.enabled},             {"publisherArgs", config.publisherArgs}}
      .dump(2);
}

std::optional<InstallConfig> LoadConfig(const std::filesystem::path &file) {
  std::ifstream in(file, std::ios::binary);
  if (!in) return std::nullopt;
  std::stringstream text;
  text << in.rdbuf();
  return ParseConfig(text.str());
}

bool SaveConfig(const std::filesystem::path &file, const InstallConfig &config) {
  std::error_code error;
  std::filesystem::create_directories(file.parent_path(), error);
  if (!SystemOnly(file.parent_path())) return false;
  auto temporary = file;
  temporary += L".new";
  {
    std::ofstream out(temporary, std::ios::binary | std::ios::trunc);
    out << SerializeConfig(config);
    if (!out) return false;
  }
  if (!SystemOnly(temporary)) return false;
  return MoveFileExW(temporary.c_str(), file.c_str(), MOVEFILE_REPLACE_EXISTING) != 0;
}

std::wstring ServiceSddl(const std::wstring &userSid) {
  // Windows' default for a service (SYSTEM, Administrators, interactive and service users), then
  // RP start, WP stop, LC query status, LO interrogate, CR user-defined control, RC read control.
  // Interactive and service users lose CR from the default: only the user who turned it on may send
  // the disable control.
  return L"D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLORC;;;IU)(A;;CCLCSWLORC;;;SU)"
         L"(A;;RPWPLCLOCRRC;;;" +
         userSid + L")";
}

std::optional<InstallRequest> ParseInstallRequest(const std::string &text) {
  json value = json::parse(text, nullptr, false);
  if (value.is_discarded() || !value.is_object()) return std::nullopt;
  InstallRequest request{Wide(Field(value, "userSid")), Field(value, "userId"), Field(value, "serverUrl"), Field(value, "pipeSecret"),
                         Wide(Field(value, "appDir")), Field(value, "gatewayUrl")};
  if (!ValidSid(request.userSid) || request.userId.empty() || request.serverUrl.empty() || !ValidSecret(request.pipeSecret) ||
      request.appDir.empty() || request.gatewayUrl.empty())
    return std::nullopt;
  return request;
}

}  // namespace lobe::service
