#pragma once

#include <cstdint>
#include <optional>

namespace lobe::service {

// What the service sees of the session its running publisher was started in, and of the console.
struct PlacementState {
  uint32_t session = 0;
  // Someone is signed in to it, and it is the user who turned remote control on.
  bool pinnedUser = false;
  // It has no screen: Remote Desktop let go of it, or a sign-in elsewhere moved it off the console.
  bool disconnected = false;
  // The pinned user's session at the console, if they sit there.
  std::optional<uint32_t> pinnedConsole;
  // The publisher says one of its tunnels carries a Remote Desktop connection.
  bool carrying = false;
  // A tunnel ended moments ago and the publisher asked for its session back at the console.
  bool handBackPending = false;
  // It is the console's, and nobody is signed in to it: Windows' sign-in screen.
  bool signInScreen = false;
};

enum class Placement {
  Keep,
  // Not the place to run: stop it, and start one at the console when the pinned user is there.
  Stop,
  // Reattach the publisher's session to the console, then keep it.
  HandBack,
};

// Whether the running publisher stays where it is. It follows the console, as always, unless it
// carries Remote Desktop: an RDP sign-in by the pinned user moves their session off the console
// (disconnected for a moment, then connected remotely) and stopping the publisher would cut the
// connection that sign-in travels on.
Placement DecidePlacement(const PlacementState &state);

// Where a publisher starts: in the pinned user's session at the console, else at Windows' sign-in
// screen when nobody is signed in at the PC (after Remote Desktop left the user's session
// disconnected, or after a restart), so the user can sign in through the stream. Never in another
// user's session.
std::optional<uint32_t> WhereToStart(std::optional<uint32_t> pinnedConsole, std::optional<uint32_t> signInScreen);

}  // namespace lobe::service
