package caller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

var (
	first  = strings.Repeat("a", minTokenLength)
	second = strings.Repeat("b", minTokenLength)
)

func TestParseCredentialsRefusesWhatCannotTellCallersApart(t *testing.T) {
	for name, value := range map[string]string{
		"nothing":      " , ",
		"no name":      "=" + first,
		"no separator": first,
		"short token":  "server=short",
		"shared token": "server=" + first + ",gateway=" + first,
	} {
		_, err := ParseCredentials(value)
		if err == nil {
			t.Errorf("%s: accepted", name)
		} else if strings.Contains(err.Error(), first) {
			t.Errorf("%s: the error repeats the token: %v", name, err)
		}
	}
}

func TestRequire(t *testing.T) {
	credentials, err := ParseCredentials("server=" + first + ", server=" + second + ", gateway=" + strings.Repeat("c", 40))
	if err != nil {
		t.Fatal(err)
	}
	handler := credentials.Require(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(Name(r.Context())))
	}))
	for _, test := range []struct {
		header, caller string
		status         int
	}{
		{"Bearer " + first, "server", 200},
		{"Bearer " + second, "server", 200}, // the other token during a rotation
		{"Bearer " + strings.Repeat("c", 40), "gateway", 200},
		{"Bearer " + strings.Repeat("d", 40), "", 401},
		{"Bearer ", "", 401},
		{first, "", 401},
		{"", "", 401},
	} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Header.Set("Authorization", test.header)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != test.status || (test.status == 200 && w.Body.String() != test.caller) {
			t.Errorf("%q: %d %q", test.header, w.Code, w.Body)
		}
	}
}
