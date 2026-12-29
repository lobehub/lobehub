//go:build linux && !cgo && !nodynamic

package picture

// The WebP library looks for a libwebp of the system unless it is told not to.
// That makes the program need a dynamic loader, which its container does not
// have, and the bytes of an image would depend on the machine.
var _ = build_with_tags_nodynamic
