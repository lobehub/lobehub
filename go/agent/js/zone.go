package js

import (
	_ "embed"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	_ "time/tzdata" // The container may have no zone files.
)

var zoneOffset = regexp.MustCompile(`^([+\-−])([01]\d|2[0-3])(?::?([0-5]\d))?$`)

//go:embed zones.txt
var zoneNames string

// zones has the names that Go knows a zone by, under their names in lower case.
var zones = sync.OnceValue(func() map[string]string {
	out := map[string]string{}
	for line := range strings.Lines(zoneNames) {
		name, meant, alias := strings.Cut(strings.TrimSpace(line), " ")
		if !alias {
			meant = name
		}
		out[strings.ToLower(name)] = meant
	}
	return out
})

// Zone finds a time zone the way Intl does: by a name whose case does not
// matter, or by a fixed offset. The machine does not decide which names there are.
func Zone(name string) (*time.Location, bool) {
	if m := zoneOffset.FindStringSubmatch(name); m != nil {
		hours, _ := strconv.Atoi(m[2])
		minutes, _ := strconv.Atoi(m[3])
		seconds := (hours*60 + minutes) * 60
		if m[1] != "+" {
			seconds = -seconds
		}
		return time.FixedZone(name, seconds), true
	}
	for i := range len(name) {
		if name[i] >= 0x80 { // ToLower turns some of these into plain letters.
			return nil, false
		}
	}
	known, ok := zones()[strings.ToLower(name)]
	if !ok {
		return nil, false
	}
	zone, err := time.LoadLocation(known)
	return zone, err == nil
}
