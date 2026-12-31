#include <gtest/gtest.h>

#include "service/Placement.h"

using namespace lobe::service;

namespace {

PlacementState AtConsole() {
  PlacementState state;
  state.session = 1;
  state.pinnedUser = true;
  state.pinnedConsole = 1;
  return state;
}

}  // namespace

TEST(Placement, FollowsTheConsoleWhenNoTunnelCarriesRemoteDesktop) {
  EXPECT_EQ(DecidePlacement(AtConsole()), Placement::Keep);
  // Signed out, or the console switched to someone else: as before, it stops.
  PlacementState away = AtConsole();
  away.pinnedConsole = std::nullopt;
  EXPECT_EQ(DecidePlacement(away), Placement::Stop);
  away.disconnected = true;
  EXPECT_EQ(DecidePlacement(away), Placement::Stop);
  PlacementState moved = AtConsole();
  moved.pinnedConsole = 2;
  EXPECT_EQ(DecidePlacement(moved), Placement::Stop);
  PlacementState signedOut = AtConsole();
  signedOut.pinnedUser = false;
  EXPECT_EQ(DecidePlacement(signedOut), Placement::Stop);
}

TEST(Placement, StaysInTheUsersSessionThroughAnRdpSignIn) {
  PlacementState state = AtConsole();
  state.carrying = true;
  EXPECT_EQ(DecidePlacement(state), Placement::Keep);
  // Moved off the console: disconnected for a moment, a sign-in screen at the console.
  state.pinnedConsole = std::nullopt;
  state.disconnected = true;
  EXPECT_EQ(DecidePlacement(state), Placement::Keep);
  // Then connected over the tunnel.
  state.disconnected = false;
  EXPECT_EQ(DecidePlacement(state), Placement::Keep);
  // Even with the user's other session at the console: it carries the connection the viewer uses.
  state.pinnedConsole = 2;
  EXPECT_EQ(DecidePlacement(state), Placement::Keep);
}

TEST(Placement, StopsWhenTheRdpSignInSignsOut) {
  PlacementState state;
  state.session = 1;
  state.carrying = true;
  state.pinnedUser = false;
  EXPECT_EQ(DecidePlacement(state), Placement::Stop);
  state.handBackPending = true;
  state.carrying = false;
  EXPECT_EQ(DecidePlacement(state), Placement::Stop);
}

TEST(Placement, HandsTheSessionBackOnceRemoteDesktopLetsGo) {
  PlacementState state;
  state.session = 1;
  state.pinnedUser = true;
  state.handBackPending = true;
  // Still connected remotely: Remote Desktop has not noticed the tunnel is gone, so wait.
  EXPECT_EQ(DecidePlacement(state), Placement::Keep);
  state.disconnected = true;
  EXPECT_EQ(DecidePlacement(state), Placement::HandBack);
  // Back at the console.
  state.disconnected = false;
  state.pinnedConsole = 1;
  EXPECT_EQ(DecidePlacement(state), Placement::Keep);
}

TEST(Placement, NeverTakesTheConsoleFromTheUsersOtherSession) {
  PlacementState state;
  state.session = 1;
  state.pinnedUser = true;
  state.disconnected = true;
  state.handBackPending = true;
  state.pinnedConsole = 2;
  EXPECT_EQ(DecidePlacement(state), Placement::Stop);
}

TEST(Placement, FollowsTheConsoleAgainOnceTheHandBackWindowPassed) {
  PlacementState state;
  state.session = 1;
  state.pinnedUser = true;
  state.handBackPending = false;
  EXPECT_EQ(DecidePlacement(state), Placement::Stop);
}

TEST(Placement, ShowsTheSignInScreenWhileNobodyIsSignedInAtThePc) {
  // After Remote Desktop (any client) let go, or a fresh start: the console shows Windows' sign-in
  // screen in a session of its own. The stream shows it, so the user can sign in from afar.
  PlacementState state;
  state.session = 2;
  state.signInScreen = true;
  EXPECT_EQ(DecidePlacement(state), Placement::Keep);
  // Signed in there: Windows brings the user's own session to the console; follow it.
  state.pinnedConsole = 1;
  EXPECT_EQ(DecidePlacement(state), Placement::Stop);
  // Someone else signed in there: never theirs.
  PlacementState other;
  other.session = 2;
  EXPECT_EQ(DecidePlacement(other), Placement::Stop);
}

TEST(Placement, StartsAtTheUsersSessionElseAtTheSignInScreen) {
  EXPECT_EQ(WhereToStart(1, 2), std::optional<uint32_t>(1));
  EXPECT_EQ(WhereToStart(std::nullopt, 2), std::optional<uint32_t>(2));
  EXPECT_EQ(WhereToStart(std::nullopt, std::nullopt), std::nullopt);
}
