#pragma once

namespace lobe::service {

// Runs as the LocalSystem service (--service); returns when the service stops.
int RunService();

// Appends a line to %ProgramData%\LobeHub Remote Control\logs\<name>.log.
void Log(const wchar_t *name, const char *format, ...);

}  // namespace lobe::service
