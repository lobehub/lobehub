package main

import (
	"os/exec"
	"strings"
	"testing"
)

// The gateway is deployed on its own. It must not contain the agent loop.
func TestTheAgentLoopIsNotLinked(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "github.com/lobehub/lobehub/go/internal/agentgateway") {
		t.Fatalf("unexpected list: %s", out)
	}
	for _, name := range strings.Fields(string(out)) {
		if strings.HasPrefix(name, "github.com/lobehub/lobehub/go/loop") {
			t.Errorf("the gateway depends on %s", name)
		}
	}
}
