package server

import "runtime/debug"

// serviceName is how the tables of other services know this one.
const serviceName = "oidc"

// version is the commit that the program was built from, as far as the build
// knows it.
func version() string {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return ""
	}
	for _, it := range info.Settings {
		if it.Key == "vcs.revision" {
			return it.Value
		}
	}
	return info.Main.Version
}
