#include "service/Placement.h"

namespace lobe::service {

Placement DecidePlacement(const PlacementState &state) {
  // Windows' sign-in screen: shown until the user signs in, then their own session takes the console.
  if (state.signInScreen) return state.pinnedConsole ? Placement::Stop : Placement::Keep;
  // Signed out (an RDP sign-out too) or someone else's: it never runs there.
  if (!state.pinnedUser) return Placement::Stop;
  if (state.pinnedConsole == state.session) return Placement::Keep;
  // The stream carries the RDP sign-in that moved this session: wherever the session went, the
  // publisher goes with it.
  if (state.carrying) return Placement::Keep;
  // The user sits at the console in another session: follow them there, as before.
  if (state.pinnedConsole) return Placement::Stop;
  if (state.handBackPending) {
    // Remote Desktop still holds the session until it notices the tunnel is gone; the service
    // waits (a bounded while) rather than take a session someone is connected to.
    return state.disconnected ? Placement::HandBack : Placement::Keep;
  }
  return Placement::Stop;
}

std::optional<uint32_t> WhereToStart(std::optional<uint32_t> pinnedConsole, std::optional<uint32_t> signInScreen) {
  return pinnedConsole ? pinnedConsole : signInScreen;
}

}  // namespace lobe::service
