package modelruntime

import (
	"net/url"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Rewrites change a finished body for the selected channel. Whoever selects the
// channel decides them, so this package knows no channel names.
type Rewrites struct {
	// MetadataUserID replaces metadata.user_id in a Messages request. An empty
	// value removes it.
	MetadataUserID *string
	// BodyDefaults add an object property under the values the body already has.
	BodyDefaults []BodyDefault
}

// BodyDefault merges `{...Value, ...body[Key]}` into requests whose path ends with Path.
type BodyDefault struct {
	Path  string
	Key   string
	Value *js.Object
}

func (r Rewrites) apply(target string, body *js.Object) *js.Object {
	path := target
	if u, err := url.Parse(target); err == nil {
		path = u.Path
	}
	if r.MetadataUserID != nil && strings.HasSuffix(path, "/v1/messages") {
		metadata := js.AsObject(body.Get("metadata")).Without("user_id")
		if *r.MetadataUserID != "" {
			metadata.Set("user_id", *r.MetadataUserID)
		}
		if metadata.Len() == 0 {
			body = body.With("metadata", js.Undefined)
		} else {
			body = body.With("metadata", metadata)
		}
	}
	for _, d := range r.BodyDefaults {
		if strings.HasSuffix(path, d.Path) {
			body = body.With(d.Key, d.Value.Clone().Assign(js.AsObject(body.Get(d.Key))))
		}
	}
	return body
}
