#include <gtest/gtest.h>

#include <windows.h>
#include <aclapi.h>
#include <sddl.h>

#include <filesystem>
#include <fstream>

#include "service/Install.h"
#include "service/Signature.h"

using namespace lobe;
using namespace lobe::service;

namespace {
const std::string kSecret(64, 'a');
}

TEST(Install, ConfigRoundTripsAndRefusesHalfAConfig) {
  InstallConfig config;
  config.userSid = L"S-1-5-21-1-2-3-1001";
  config.userId = "user-1";
  config.serverUrl = "https://app.lobehub.com";
  config.gatewayUrl = "https://gateway.lobehub.com";
  config.pipeSecret = kSecret;
  config.appDir = L"C:\\Users\\x\\AppData\\Local\\Programs\\LobeHub\\resources\\remote-control";
  config.connectionId = "c1";
  config.enabled = false;
  auto parsed = ParseConfig(SerializeConfig(config));
  ASSERT_TRUE(parsed);
  EXPECT_EQ(parsed->userSid, config.userSid);
  EXPECT_EQ(parsed->appDir, config.appDir);
  EXPECT_FALSE(parsed->enabled);
  EXPECT_EQ(parsed->publisherArgs, "--publisher");
  EXPECT_FALSE(ParseConfig(R"({"userSid":"nope","userId":"u","serverUrl":"s","pipeSecret":")" + kSecret + R"("})"));
  EXPECT_FALSE(ParseConfig(R"({"userSid":"S-1-5-18","userId":"u","serverUrl":"s","pipeSecret":"short"})"));
}

TEST(Install, RequestNeedsEveryField) {
  std::string good = R"({"userSid":"S-1-5-21-1-2-3-1001","userId":"u","serverUrl":"https://s","gatewayUrl":"https://g","pipeSecret":")" + kSecret +
                     R"(","appDir":"C:\\x"})";
  // Without the gateway the publisher would follow whatever gateway a pipe client names.
  std::string noGateway = good;
  noGateway.replace(noGateway.find(R"("gatewayUrl":"https://g",)"), std::string(R"("gatewayUrl":"https://g",)").size(), "");
  EXPECT_FALSE(ParseInstallRequest(noGateway));
  EXPECT_TRUE(ParseInstallRequest(good));
  EXPECT_FALSE(ParseInstallRequest(R"({"userSid":"S-1-5-21-1-2-3-1001","userId":"u","serverUrl":"https://s","pipeSecret":")" + kSecret + R"("})"));
}

TEST(Install, ServiceGrantsTheUserStartStopAndDisableButNotConfiguration) {
  auto sddl = ServiceSddl(L"S-1-5-21-1-2-3-1001");
  EXPECT_NE(sddl.find(L"(A;;RPWPLCLOCRRC;;;S-1-5-21-1-2-3-1001)"), std::wstring::npos);
  // DC (change config) would let the user point the SYSTEM service at any program.
  auto userAce = sddl.substr(sddl.rfind(L"(A;;"));
  EXPECT_EQ(userAce.find(L"DC"), std::wstring::npos);
  // Other interactive users cannot send the disable control (CR).
  EXPECT_NE(sddl.find(L"(A;;CCLCSWLORC;;;IU)"), std::wstring::npos);
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  EXPECT_TRUE(ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &descriptor, nullptr));
  LocalFree(descriptor);
}

TEST(Install, SavedConfigIsKeptFromOrdinaryUsers) {
  auto dir = std::filesystem::temp_directory_path() / (L"lobe-rc-test-" + std::to_wstring(GetCurrentProcessId()));
  InstallConfig config;
  config.userSid = L"S-1-5-21-1-2-3-1001";
  config.userId = "user-1";
  config.serverUrl = "https://app.lobehub.com";
  config.gatewayUrl = "https://gateway.lobehub.com";
  config.pipeSecret = kSecret;
  ASSERT_TRUE(SaveConfig(dir / L"config.json", config));
  for (const auto &path : {dir, dir / L"config.json"}) {
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    ASSERT_EQ(GetNamedSecurityInfoW(path.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr, nullptr, nullptr,
                                    &descriptor),
              static_cast<DWORD>(ERROR_SUCCESS));
    LPWSTR text = nullptr;
    ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor, SDDL_REVISION_1, DACL_SECURITY_INFORMATION, &text, nullptr);
    std::wstring sddl = text;
    LocalFree(text);
    LocalFree(descriptor);
    // Protected, SYSTEM and Administrators only: no Users, Authenticated Users or Everyone.
    EXPECT_EQ(sddl.rfind(L"D:P", 0), 0u) << sddl;
    EXPECT_NE(sddl.find(L";;;SY)"), std::wstring::npos) << sddl;
    for (const wchar_t *other : {L";;;BU)", L";;;AU)", L";;;WD)", L";;;IU)"}) EXPECT_EQ(sddl.find(other), std::wstring::npos) << sddl;
  }
  auto loaded = LoadConfig(dir / L"config.json");
  ASSERT_TRUE(loaded);
  EXPECT_EQ(loaded->userId, "user-1");
  std::filesystem::remove_all(dir);
}

TEST(Signature, VerifiesTheFileItSignedAndNothingElse) {
  auto dir = std::filesystem::temp_directory_path();
  auto file = dir / (L"lobe-rc-sig-" + std::to_wstring(GetCurrentProcessId()) + L".bin");
  {
    std::ofstream out(file, std::ios::binary);
    out << "program bytes";
  }
  auto pair = crypto::GenerateEd25519();
  ASSERT_TRUE(SignFile(file, pair.privateKey));
  EXPECT_TRUE(VerifyFile(file, pair.publicKey));
  EXPECT_FALSE(VerifyFile(file, crypto::GenerateEd25519().publicKey));
  {
    std::ofstream out(file, std::ios::binary | std::ios::app);
    out << "!";
  }
  EXPECT_FALSE(VerifyFile(file, pair.publicKey));
  std::filesystem::remove(SignatureOf(file));
  EXPECT_FALSE(VerifyFile(file, pair.publicKey));
  std::filesystem::remove(file);
}

TEST(Signature, ComparesVersions) {
  EXPECT_TRUE(IsNewer("2.3.14.0", "2.3.13.0"));
  EXPECT_TRUE(IsNewer("2.10.0.0", "2.9.9.9"));
  EXPECT_FALSE(IsNewer("2.3.13.0", "2.3.13.0"));
  EXPECT_FALSE(IsNewer("2.3.12.0", "2.3.13.0"));
  EXPECT_TRUE(IsNewer("2.3.13.1", "2.3.13"));
}
