package devicetool

import (
	"cmp"
	"math"
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// pointGrid is how close two points, in pixels, count as the same place.
	pointGrid = 32
	pointHint = "Repeated pointer actions in the same region returned the same state; capture the screen or inspect the target window before clicking again."
)

var (
	pointCommands = []string{
		"input.click", "input.clickPoint", "input.doubleClickPoint", "input.drag", "input.dragPoint",
		"input.hoverPoint", "input.mouseDown", "input.mouseUp", "input.movePoint", "input.scrollPoint",
	}
	pointFlags = []string{"--from-x", "--from-y", "--to-x", "--to-y", "--x", "--y"}
	pointText  = regexp.MustCompile(`^-?[0-9]+(?:\.[0-9]+)?$`)
	// changingFields differ between two answers that say the same.
	changingFields = []string{
		"duration_ms", "elapsed_ms", "finished_at", "from_point", "point", "requested_point", "run_id",
		"screen_point", "stack_index", "started_at", "store_root", "timestamp", "to_point",
	}
)

// withRepeatSignal tells the limits of the run what a command at a point of the
// screen did and what came of it, without what differs each time. Otherwise a
// model that clicks at one place again and again looks as if it did something
// new. It follows `withAuvRepeatSignal`, and `withRepeatSignalState` for where
// the signal goes.
func withRepeatSignal(args any, result *js.Object) *js.Object {
	if !js.Truthy(result.Get("success")) {
		return result
	}
	action := pointAction(js.AsObject(args).Get("argv"))
	if action == "" {
		return result
	}
	signal := js.Obj("actionKey", action, "hint", pointHint)
	if answer := steadyAnswer(result.Get("content")); answer != "" {
		signal.Set("resultKey", answer)
	}
	command, _, _ := strings.Cut(action, "|")
	return result.With("state", js.AsObject(result.Get("state")).With("_repeatSignal", signal.Set("scope", command)))
}

// pointAction names a command and its place, or is empty for any other command.
func pointAction(argv any) string {
	var words []string
	items, _ := js.AsArray(argv)
	for _, item := range items {
		if word, ok := item.(string); ok {
			words = append(words, word)
		}
	}
	if len(words) > 0 && words[0] == "invoke" {
		words = words[1:]
	}
	if len(words) == 0 || !slices.Contains(pointCommands, words[0]) || slices.Contains(words, "--help") || slices.Contains(words, "-h") {
		return ""
	}
	option := func(name, value string) string {
		if slices.Contains(pointFlags, name) {
			value = onGrid(value)
		}
		return name + "=" + value
	}
	var places, options []string
	for i := 1; i < len(words); i++ {
		word := words[i]
		name, value, joined := strings.Cut(word, "=")
		switch {
		case !strings.HasPrefix(word, "--"):
			if pointText.MatchString(word) {
				word = onGrid(word)
			}
			places = append(places, word)
		case joined:
			options = append(options, option(name, value))
		case i+1 < len(words) && !strings.HasPrefix(words[i+1], "--"):
			i++
			options = append(options, option(word, words[i]))
		default:
			options = append(options, word)
		}
	}
	// JavaScript sorts text by its UTF-16 units.
	slices.SortFunc(options, func(a, b string) int { return cmp.Or(slices.Compare(js.ToUnits(a), js.ToUnits(b)), cmp.Compare(a, b)) })
	action := words[0]
	if place := strings.Join(places, ","); place != "" {
		action += "|" + place
	}
	for _, one := range options {
		action += "|" + one
	}
	return action
}

// onGrid is the number of the cell a coordinate is in. Other text stays.
func onGrid(text string) string {
	value := js.ToNumber(text)
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return text
	}
	return js.String(math.Floor(value / pointGrid))
}

// steadyAnswer is the answer of a device without what differs each time, or
// empty when it is no JSON.
func steadyAnswer(content any) string {
	value, err := js.Parse(js.AsString(content))
	if err != nil {
		return ""
	}
	if answer := js.AsObject(value); answer != nil {
		value = answer.Without("argv")
	} else if _, ok := js.AsArray(value); !ok {
		return ""
	}
	return string(js.Stringify(js.SortKeys(withoutChanging(value))))
}

func withoutChanging(value any) any {
	if items, ok := js.AsArray(value); ok {
		kept := make([]any, len(items))
		for i, item := range items {
			kept[i] = withoutChanging(item)
		}
		return kept
	}
	object := js.AsObject(value)
	if object == nil {
		return value
	}
	kept := object.Without(changingFields...)
	for key, field := range kept.Clone().All() {
		kept.Set(key, withoutChanging(field))
	}
	return kept
}
