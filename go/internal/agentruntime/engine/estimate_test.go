package engine

import (
	"context"
	"log/slog"
	"slices"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/agentruntime"
)

// The estimate says which tools and which instructions take the room, each in
// the section of the messages that carry it.
func TestTheEstimateNamesWhatTakesTheRoom(t *testing.T) {
	w := newWorld(t)
	estimate := &Engine{Config: Config{Snapshots: w, Names: agentruntime.ToolNames{MaxLength: 64}, Now: time.Now, Mark: func() string { return "mark" }, Log: slog.Default()}}
	found, err := estimate.Estimate(context.Background(), w.request())
	w.ok(err)
	parts := map[string][]string{}
	for _, section := range found.GetSections() {
		var sum uint64
		for _, child := range section.GetChildren() {
			parts[section.GetId()] = append(parts[section.GetId()], child.GetId())
			sum += child.GetTokens()
		}
		if len(section.GetChildren()) > 0 && sum != section.GetTokens() {
			t.Errorf("the parts of %s add up to %d, not %d", section.GetId(), sum, section.GetTokens())
		}
	}
	for section, part := range map[string]string{"tools": "files", "system": "SystemRoleInjector", "history": "ToolSystemRoleProvider"} {
		if !slices.Contains(parts[section], part) {
			t.Errorf("%s has no %s: %v", section, part, parts[section])
		}
	}
	if slices.Contains(parts["system"], "ToolSystemRoleProvider") {
		t.Errorf("the instructions of the tools are counted twice: %v", parts)
	}
}
