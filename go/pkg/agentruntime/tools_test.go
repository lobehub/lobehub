package agentruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestTools(t *testing.T) {
	compare(t, "tools", map[string]answer{
		"offer": func(in *js.Object) (any, error) {
			choice := ToolChoice{
				Set: js.AsObject(in.Get("set")), Activated: array(in.Get("activated")), Device: in.Get("device") == true,
				Finishing: in.Get("finishing") == true, Alone: in.Get("alone") == true, Restricted: js.AsObject(in.Get("restricted")),
			}
			if allowed, ok := js.AsArray(in.Get("allowed")); ok {
				choice.Allowed = append([]string{}, stringsOf(allowed)...)
			}
			offer := ToolNames{64}.Offer(choice)
			return js.Obj("tools", list(offer.Tools), "enabled", list(offer.Enabled), "manifests", offer.Manifests,
				"prompt", offer.Prompt, "discovery", orNull(offer.Discovery), "sources", offer.Sources), nil
		},
	})
}
