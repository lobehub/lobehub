package trace

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// object is a JSON object whose values keep their bytes. References name values
// by the hash of these bytes, so nothing may write them in another way.
type object []field

type field struct {
	name  string
	value []byte
}

func parseObject(raw []byte) (object, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return nil, errCorrupt
	}
	return readFields(d)
}

// readFields reads what is left of an object.
func readFields(d *json.Decoder) (object, error) {
	o := object{}
	for d.More() {
		name, err := d.Token()
		if err != nil {
			return nil, err
		}
		var value json.RawMessage
		if err = d.Decode(&value); err != nil {
			return nil, err
		}
		o = append(o, field{name.(string), value})
	}
	_, err := d.Token()
	return o, err
}

func (o object) find(name string) int {
	for i := range o {
		if o[i].name == name {
			return i
		}
	}
	return -1
}

// get returns nil for a field that is missing or null.
func (o object) get(name string) []byte {
	if i := o.find(name); i >= 0 && string(o[i].value) != "null" {
		return o[i].value
	}
	return nil
}

func (o *object) set(name string, value []byte) {
	if i := o.find(name); i >= 0 {
		(*o)[i].value = value
		return
	}
	*o = append(*o, field{name, value})
}

func (o *object) remove(name string) {
	if i := o.find(name); i >= 0 {
		*o = append((*o)[:i:i], (*o)[i+1:]...)
	}
}

func (o object) bytes() []byte {
	out := []byte{'{'}
	for i, f := range o {
		if i > 0 {
			out = append(out, ',')
		}
		out = append(append(out, js.Stringify(f.name)...), ':')
		out = append(out, f.value...)
	}
	return append(out, '}')
}

// join joins two lists.
func join(a, b []byte) []byte {
	a, b = bytes.TrimSpace(a), bytes.TrimSpace(b)
	if len(a) < 2 || a[0] != '[' || len(bytes.TrimSpace(a[1:len(a)-1])) == 0 {
		return b
	}
	if len(b) < 2 || b[0] != '[' || len(bytes.TrimSpace(b[1:len(b)-1])) == 0 {
		return a
	}
	out := make([]byte, 0, len(a)+len(b))
	return append(append(append(out, a[:len(a)-1]...), ','), b[1:]...)
}

func fingerprint(b []byte) string {
	digest := sha256.Sum256(b)
	return hex.EncodeToString(digest[:])
}

// refOf names a value as the traces of the previous engine do.
func refOf(b []byte) string {
	digest := sha256.Sum256(b)
	return base64.RawURLEncoding.EncodeToString(digest[:])[:22]
}

var secrets = map[string]bool{
	"authorization": true, "authorizationref": true, "proxyauthorization": true, "cookie": true, "setcookie": true, "apikey": true,
	"accesstoken": true, "refreshtoken": true, "clientsecret": true, "privatekey": true, "grant": true, "credential": true,
}

var separators = strings.NewReplacer("-", "", "_", "")

func secret(name string) bool {
	return len(name) >= 5 && len(name) <= 20 && secrets[separators.Replace(strings.ToLower(name))]
}

// harmless reports whether a value has no property that holds a secret. Text
// that mentions one is only text. The parameters of a tool may be called like
// one as well: a schema describes them, and has no value.
func harmless(value any, depth int) bool {
	if depth > 80 {
		return false
	}
	if items, ok := js.AsArray(value); ok {
		for _, item := range items {
			if !harmless(item, depth+1) {
				return false
			}
		}
		return true
	}
	for name, v := range js.AsObject(value).All() {
		if declared := js.AsObject(v); name == "properties" && declared != nil {
			for param, schema := range declared.All() {
				if js.AsObject(schema) == nil && secret(param) || !harmless(schema, depth+2) {
					return false
				}
			}
		} else if secret(name) || !harmless(v, depth+1) {
			return false
		}
	}
	return true
}
