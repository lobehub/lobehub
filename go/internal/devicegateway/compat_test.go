package devicegateway

import (
	"bufio"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestProductDeviceClient(t *testing.T) {
	root := os.Getenv("LOBEHUB_CHECKOUT")
	if root == "" {
		t.Skip("set LOBEHUB_CHECKOUT to use the product Device Gateway client")
	}
	script, err := filepath.Abs("testdata/client.mts")
	if err != nil {
		t.Fatal(err)
	}
	f := start(t, setup(t, nil))
	cmd := exec.CommandContext(f.ctx, "bun", script)
	cmd.Dir = root
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "GATEWAY=" + f.BaseURL, "TICKET=" + f.ticket(t, owner, "")}
	cmd.Stderr = os.Stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			input.Close()
			cmd.Wait()
		}
	}()
	scan := bufio.NewScanner(output)
	if !scan.Scan() || scan.Text() != "online" {
		t.Fatal("client handshake failed", scan.Text())
	}
	info, err := f.Lookup(f.ctx, owner)
	if err != nil || !info.Online {
		t.Fatal(info, err)
	}
	result, err := f.Dispatch(f.ctx, Request{Target: owner, OperationID: "op", ActionID: "act", DispatchID: "disp", ToolCallID: "tool", SessionEpoch: info.SessionEpoch, ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{}`), DeadlineMS: time.Now().Add(5 * time.Second).UnixMilli()})
	if err != nil || result.Status != "completed" || !strings.Contains(string(result.Result), "product-client") {
		t.Fatal(result, err)
	}
	input.Close()
	if err = cmd.Wait(); err != nil {
		t.Fatal(err)
	}
}
