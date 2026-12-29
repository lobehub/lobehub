#pragma once

#include <filesystem>
#include <optional>
#include <string>

namespace lobe::service {

constexpr const wchar_t *kServiceName = L"LobeHubRemoteControl";
constexpr const wchar_t *kProgramName = L"lobehub-remote-control.exe";
// Disables the service: sent by the user who turned it on (they hold this right, not "change config").
constexpr unsigned long kDisableControl = 128;

// %ProgramFiles%\LobeHub Remote Control: only administrators and SYSTEM may write there.
std::filesystem::path InstallDir();
// The service's own copy, which only a new install replaces.
std::filesystem::path ServiceProgram();
// The copy the service runs in the user's session, which it updates from LobeHub's own copy.
std::filesystem::path PublisherProgram();
// %ProgramData%\LobeHub Remote Control: config and logs, readable by SYSTEM alone.
std::filesystem::path DataDir();

// What the install fixed, kept where only SYSTEM can read it.
struct InstallConfig {
  std::wstring userSid;
  std::string userId;
  std::string serverUrl;
  // The Device Gateway the app was signed in to: the publisher connects nowhere else.
  std::string gatewayUrl;
  // Hex; the app proves the pipe with it.
  std::string pipeSecret;
  // LobeHub's resources folder, where newer publishers come from.
  std::wstring appDir;
  std::string connectionId;
  bool enabled = true;
  // What the service passes the program it starts in the session (tests swap in --probe-capture).
  std::string publisherArgs = "--publisher";
};

std::optional<InstallConfig> ParseConfig(const std::string &json);
std::string SerializeConfig(const InstallConfig &config);
std::optional<InstallConfig> LoadConfig(const std::filesystem::path &file);
// What the config folder and file allow: SYSTEM and Administrators, nobody else.
constexpr const wchar_t *kConfigSddl = L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
// Writes it, the folder and the file readable by SYSTEM and Administrators alone.
bool SaveConfig(const std::filesystem::path &file, const InstallConfig &config);
std::filesystem::path ConfigFile();

// The service's security descriptor: the usual one, plus start, stop, query and the disable control
// for the one user who turned it on.
std::wstring ServiceSddl(const std::wstring &userSid);

// What LobeHub hands the elevated installer, in a file it deletes (not on the command line, where
// any process could read the secret).
struct InstallRequest {
  std::wstring userSid;
  std::string userId;
  std::string serverUrl;
  std::string pipeSecret;
  std::wstring appDir;
  std::string gatewayUrl;
};
std::optional<InstallRequest> ParseInstallRequest(const std::string &json);

// Run elevated. Errors are written to `error`.
bool Install(const std::filesystem::path &requestFile, std::string &error);
bool Uninstall(std::string &error);

std::wstring Wide(const std::string &text);
std::string Narrow(const std::wstring &text);

}  // namespace lobe::service
