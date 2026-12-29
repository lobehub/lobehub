package main

import (
	"os/exec"
	"regexp"
	"slices"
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
	// Where turns are kept in Redis is all that the gateway may know of the engine.
	engine := regexp.MustCompile(`^github\.com/lobehub/lobehub/go/(internal/agentruntime|pkg/(agentruntime|contextengine|conversationflow|modelbank|modelruntime|sharp|tokenestimator))(/|$)`)
	shared := []string{"github.com/lobehub/lobehub/go/internal/agentruntime/fleet", "github.com/lobehub/lobehub/go/internal/agentruntime/state"}
	for _, name := range strings.Fields(string(out)) {
		if engine.MatchString(name) && !slices.Contains(shared, name) {
			t.Errorf("the gateway depends on %s", name)
		}
	}
}
