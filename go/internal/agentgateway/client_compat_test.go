package agentgateway

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// Set LOBEHUB_CHECKOUT to a trusted product checkout with dependencies
// installed to exercise both ticket issuance and the shipping TypeScript mux.
func TestProductMux(t *testing.T) {
	root := os.Getenv("LOBEHUB_CHECKOUT")
	if root == "" {
		t.Skip("set LOBEHUB_CHECKOUT to run the product mux")
	}
	script, err := filepath.Abs("testdata/mux.mts")
	if err != nil {
		t.Fatal(err)
	}
	s := newTestServer(t)
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "bun", script)
	cmd.Dir = root
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"),
		"GATEWAY_URL=" + s.url, "JWKS_KEY=" + testticket.Default.JWKS,
	}
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancel()
			_ = cmd.Wait()
		}
	}()
	scan := bufio.NewScanner(stdout)
	expect := func(want string) {
		t.Helper()
		if !scan.Scan() || scan.Text() != want {
			t.Fatalf("mux expected %q, received %q (%v)", want, scan.Text(), scan.Err())
		}
	}
	expect("pending")
	p := s.publisher(t, s.init)
	publish(t, p, "start", event("stream_start", ""))
	expect("disconnected")
	publish(t, p, "delta", event("stream_chunk", "hello"))
	if err := p.End(t.Context(), "final", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	if _, err = io.WriteString(input, "resume\n"); err != nil {
		t.Fatal(err)
	}
	if err = input.Close(); err != nil {
		t.Fatal(err)
	}
	expect("completed")
	if err = cmd.Wait(); err != nil {
		t.Fatal(err)
	}
}
