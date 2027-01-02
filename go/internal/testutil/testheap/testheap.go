// Package testheap tells whether a value is still in memory.
package testheap

import (
	"runtime"
	"strings"
	"unsafe"
	"weak"
)

// Part returns text as a piece of a large string, the way a parser cuts values out
// of a document. kept reports whether by still holds on to that document.
func Part(text string) (part string, kept func(by any) bool) {
	const before = 1 << 20
	whole := strings.Repeat(" ", before) + text
	left := weak.Make(unsafe.StringData(whole))
	return whole[before:], func(by any) bool {
		runtime.GC()
		found := left.Value() != nil
		runtime.KeepAlive(by)
		return found
	}
}
