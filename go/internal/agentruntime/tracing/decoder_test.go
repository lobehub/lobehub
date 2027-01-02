package tracing

import (
	"bytes"
	"math/rand/v2"
	"testing"

	"github.com/lobehub/lobehub/go/internal/testutil/testheap"
)

// Decoders wait for their next use for as long as the process lives. They must not
// keep the parts of a trace in memory until then.
func TestADecoderKeepsNothing(t *testing.T) {
	random := make([]byte, 300<<10)
	_, _ = rand.NewChaCha8([32]byte{}).Read(random)
	for name, plain := range map[string][]byte{"text": bytes.Repeat([]byte("a large conversation "), 50_000), "what does not compress": random} {
		t.Run(name, func(t *testing.T) {
			body := compress(plain)
			raw, err := decompress(body)
			if err != nil || !bytes.Equal(raw, plain) {
				t.Fatalf("read %d of %d bytes: %v", len(raw), len(plain), err)
			}
			if testheap.Bytes(raw)(decoder) {
				t.Error("what was read is still in memory")
			}
			if testheap.Bytes(body)(decoder) {
				t.Error("what it was read from is still in memory")
			}
		})
	}
}
