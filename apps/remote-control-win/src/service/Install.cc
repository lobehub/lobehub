#include <windows.h>
#include <sddl.h>

#include <fstream>
#include <sstream>

#include "common/Crypto.h"
#include "rc_public_key.h"
#include "service/Install.h"
#include "service/Signature.h"

namespace lobe::service {
namespace {

std::filesystem::path SelfPath() {
  wchar_t path[MAX_PATH] = {};
  GetModuleFileNameW(nullptr, path, MAX_PATH);
  return path;
}

std::string LastError(const char *what) { return std::string(what) + " failed (" + std::to_string(GetLastError()) + ")"; }

bool CopyProgram(const std::filesystem::path &from, const std::filesystem::path &to, std::string &error) {
  std::error_code code;
  std::filesystem::create_directories(to.parent_path(), code);
  if (!CopyFileW(from.c_str(), to.c_str(), FALSE) || !CopyFileW(SignatureOf(from).c_str(), SignatureOf(to).c_str(), FALSE)) {
    error = LastError("copying the program");
    return false;
  }
  if (!VerifyFile(to, PublicKey())) {
    error = "the copied program's signature does not check out";
    return false;
  }
  return true;
}

// Stops the service and waits up to 20 s for it.
void StopService(SC_HANDLE service) {
  SERVICE_STATUS status{};
  ControlService(service, SERVICE_CONTROL_STOP, &status);
  for (int i = 0; i < 80; i++) {
    if (!QueryServiceStatus(service, &status) || status.dwCurrentState == SERVICE_STOPPED) return;
    Sleep(250);
  }
}

}  // namespace

bool Install(const std::filesystem::path &requestFile, std::string &error) {
  std::ifstream in(requestFile, std::ios::binary);
  std::stringstream text;
  text << in.rdbuf();
  in.close();
  std::error_code code;
  std::filesystem::remove(requestFile, code);
  auto request = ParseInstallRequest(text.str());
  if (!request) {
    error = "the install request is incomplete";
    return false;
  }
  auto self = SelfPath();
  if (!VerifyFile(self, PublicKey())) {
    error = "this program's signature does not check out";
    return false;
  }

  SC_HANDLE manager = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_ALL_ACCESS);
  if (!manager) {
    error = LastError("OpenSCManager");
    return false;
  }
  SC_HANDLE service = OpenServiceW(manager, kServiceName, SERVICE_ALL_ACCESS);
  if (service) StopService(service);

  if (!CopyProgram(self, ServiceProgram(), error) || !CopyProgram(self, PublisherProgram(), error)) {
    if (service) CloseServiceHandle(service);
    CloseServiceHandle(manager);
    return false;
  }

  InstallConfig config;
  if (auto previous = LoadConfig(ConfigFile())) config.connectionId = previous->connectionId;
  if (config.connectionId.empty()) config.connectionId = crypto::Hex(crypto::Random(16));
  config.userSid = request->userSid;
  config.userId = request->userId;
  config.serverUrl = request->serverUrl;
  config.gatewayUrl = request->gatewayUrl;
  config.pipeSecret = request->pipeSecret;
  config.appDir = request->appDir;
  config.enabled = true;
  if (!SaveConfig(ConfigFile(), config)) {
    error = "could not write the configuration";
    if (service) CloseServiceHandle(service);
    CloseServiceHandle(manager);
    return false;
  }

  std::wstring command = L"\"" + ServiceProgram().wstring() + L"\" --service";
  if (service) {
    ChangeServiceConfigW(service, SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START, SERVICE_ERROR_NORMAL, command.c_str(), nullptr,
                         nullptr, nullptr, L"LocalSystem", nullptr, L"LobeHub Remote Control");
  } else {
    service = CreateServiceW(manager, kServiceName, L"LobeHub Remote Control", SERVICE_ALL_ACCESS, SERVICE_WIN32_OWN_PROCESS,
                             SERVICE_AUTO_START, SERVICE_ERROR_NORMAL, command.c_str(), nullptr, nullptr, nullptr, nullptr, nullptr);
  }
  if (!service) {
    error = LastError("CreateService");
    CloseServiceHandle(manager);
    return false;
  }
  SERVICE_DESCRIPTIONW description{const_cast<wchar_t *>(
      L"Lets your other devices see and operate this PC through LobeHub, including programs running as administrator. "
      L"Turn it off in LobeHub: Settings > Devices > This PC.")};
  ChangeServiceConfig2W(service, SERVICE_CONFIG_DESCRIPTION, &description);
  SC_ACTION restart[3] = {{SC_ACTION_RESTART, 5000}, {SC_ACTION_RESTART, 5000}, {SC_ACTION_RESTART, 30000}};
  SERVICE_FAILURE_ACTIONSW failure{86400, nullptr, nullptr, 3, restart};
  ChangeServiceConfig2W(service, SERVICE_CONFIG_FAILURE_ACTIONS, &failure);

  PSECURITY_DESCRIPTOR descriptor = nullptr;
  bool secured = ConvertStringSecurityDescriptorToSecurityDescriptorW(ServiceSddl(config.userSid).c_str(), SDDL_REVISION_1,
                                                                      &descriptor, nullptr) &&
                 SetServiceObjectSecurity(service, DACL_SECURITY_INFORMATION, descriptor);
  if (descriptor) LocalFree(descriptor);
  if (!secured) {
    error = LastError("SetServiceObjectSecurity");
    CloseServiceHandle(service);
    CloseServiceHandle(manager);
    return false;
  }
  const wchar_t *args[] = {L"--enable"};
  bool started = StartServiceW(service, 1, args) || GetLastError() == ERROR_SERVICE_ALREADY_RUNNING;
  if (!started) error = LastError("StartService");
  CloseServiceHandle(service);
  CloseServiceHandle(manager);
  return started;
}

bool Uninstall(std::string &error) {
  SC_HANDLE manager = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_ALL_ACCESS);
  if (!manager) {
    error = LastError("OpenSCManager");
    return false;
  }
  if (SC_HANDLE service = OpenServiceW(manager, kServiceName, SERVICE_ALL_ACCESS)) {
    StopService(service);
    if (!DeleteService(service)) error = LastError("DeleteService");
    CloseServiceHandle(service);
  }
  CloseServiceHandle(manager);
  std::error_code code;
  std::filesystem::remove_all(DataDir(), code);
  // The running uninstaller may be the service's own copy: what cannot go now goes at the next restart.
  for (const auto &path : {ServiceProgram(), SignatureOf(ServiceProgram()), PublisherProgram(), SignatureOf(PublisherProgram())}) {
    if (!DeleteFileW(path.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND)
      MoveFileExW(path.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
  }
  std::filesystem::remove(InstallDir() / L"service", code);
  std::filesystem::remove(InstallDir() / L"publisher", code);
  std::filesystem::remove(InstallDir(), code);
  return error.empty();
}

}  // namespace lobe::service
