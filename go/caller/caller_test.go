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

// secret looks like the output of "openssl rand -base64 32": its padding reads
// like the separator between a name and a token.
const secret = "HI/qEIKa2mXv0T5cJrW8sYb1NfLdGu9oPz4hQe7RkyZ="

func TestParseCredentialsRefusesWhatCannotTellCallersApart(t *testing.T) {
	for name, value := range map[string]string{
		"nothing":      " , ",
		"no name":      "=" + first,
		"no separator": first,
		"padded token": secret,
		"only padding": secret + "=",
		"wrong order":  secret + "=server",
		"short token":  "server=short",
		"bad name":     "Server 1=" + first,
		"shared token": "server=" + first + ",gateway=" + first,
		// No HTTP client can send these, and some name the whole value when they fail.
		"line break":   "server=" + first + "\n" + first,
		"space":        "server=" + first + " " + first,
		"not in ASCII": "server=" + first + "é",
	} {
		_, err := ParseCredentials(value)
		if err == nil {
			t.Errorf("%s: accepted", name)
		} else if strings.Contains(err.Error(), first) || strings.Contains(err.Error(), secret[:8]) {
			t.Errorf("%s: the error repeats the token: %v", name, err)
		}
	}
}

func TestAPaddedTokenIsAccepted(t *testing.T) {
	credentials, err := ParseCredentials("server=" + secret)
	if err != nil {
		t.Fatal(err)
	}
	if name, known := credentials.identify(secret); !known || name != "server" {
		t.Errorf("got %q, %v", name, known)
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
