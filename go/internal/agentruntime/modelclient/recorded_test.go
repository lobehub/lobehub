package modelclient

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// recorded calls check with every line of a kind that scripts/record-upstream.mts wrote.
func recorded(t *testing.T, kind string, check func(t *testing.T, line string, row *js.Object)) {
	t.Helper()
	file, err := os.Open("testdata/upstream.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	count := 0
	lines := bufio.NewScanner(file)
	for lines.Buffer(nil, 1<<20); lines.Scan(); {
		value, err := js.Parse(lines.Text())
		if err != nil {
			t.Fatal(err)
		}
		if row := js.AsObject(value); row.Get("kind") == kind {
			count++
			check(t, lines.Text(), row)
		}
	}
	if count == 0 {
		t.Fatalf("nothing was recorded for %s", kind)
	}
}

const recordedNow = 1_766_491_724_000

func TestRetriesLikeTheLibraries(t *testing.T) {
	clients := map[string]modelruntime.Client{
		"openai": modelruntime.OpenAIClient, "anthropic": modelruntime.AnthropicClient, "aws": modelruntime.AWSClient, "azure": modelruntime.AzureClient, "google": modelruntime.GoogleClient,
	}
	recorded(t, "retry", func(t *testing.T, line string, row *js.Object) {
		rule := retry{
			client: clients[js.AsString(row.Get("client"))], most: -1,
			now: func() time.Time { return time.UnixMilli(recordedNow) }, random: func() float64 { return 0.5 },
		}
		if most, ok := row.Get("most").(float64); ok {
			rule.most = int(most)
		}
		script, _ := js.AsArray(row.Get("script"))
		waits := []float64{}
		for tried := 1; ; tried++ {
			reply := js.AsObject(script[min(tried, len(script))-1])
			var answer *http.Response
			err := error(syscall.ECONNRESET)
			if status := reply.Get("status").(float64); status != 0 {
				answer, err = &http.Response{StatusCode: int(status), Header: http.Header{}}, nil
				for name, value := range js.AsObject(reply.Get("headers")).All() {
					answer.Header.Set(name, value.(string))
				}
			}
			wait, again := rule.next(tried, answer, err)
			if !again {
				break
			}
			waits = append(waits, float64(wait)/float64(time.Millisecond))
		}
		got, _ := json.Marshal(waits)
		want, _ := json.Marshal(row.Get("waits"))
		// A library that waits for no time at all sets no timer.
		if sent, _ := js.AsArray(row.Get("headers")); len(sent) != len(waits)+1 || strings.ReplaceAll(string(got), "0,0", "0") != strings.ReplaceAll(string(want), "0,0", "0") {
			t.Errorf("waits %s in %s", got, line)
		}
	})
}

func TestFallbackLikeTheRouter(t *testing.T) {
	recorded(t, "fallback", func(t *testing.T, line string, row *js.Object) {
		detail := js.AsObject(row.Get("failure"))
		if got := stopsFallback(&modelruntime.Failure{Type: js.AsString(detail.Get("errorType")), Detail: detail}); got != row.Get("stop") {
			t.Errorf("stops %t: %s", got, line)
		}
	})
}

func TestVault(t *testing.T) {
	other := base64.StdEncoding.EncodeToString(make([]byte, 32))
	recorded(t, "vault", func(t *testing.T, line string, row *js.Object) {
		secret, sealed, fields := row.Get("secret").(string), row.Get("sealed").(string), row.Get("fields").(string)
		for _, keys := range [][2]string{{secret, ""}, {other, secret}, {secret, other}, {strings.TrimRight(secret, "="), " "}} {
			v, err := newVault(keys[0], keys[1])
			if err != nil {
				t.Fatal(err)
			}
			opened, err := v.open(sealed)
			if err != nil || string(js.Stringify(opened)) != fields {
				t.Fatalf("%v %s of %s", err, js.Stringify(opened), line)
			}
			if again, err := v.open(v.seal(opened)); err != nil || string(js.Stringify(again)) != fields {
				t.Fatalf("%v: a sealed vault does not open", err)
			}
		}
		v, _ := newVault(other, "")
		if _, err := v.open(sealed); !errors.Is(err, errSealed) {
			t.Fatalf("the wrong key gave %v", err)
		}
		v, _ = newVault(secret, "")
		for _, broken := range []string{"", "a:b", "zz:zz:zz", "00:00:00", sealed + "00", sealed[2:]} {
			if _, err := v.open(broken); !errors.Is(err, errSealed) {
				t.Fatalf("%q gave %v", broken, err)
			}
		}
	})
	for _, keys := range [][2]string{{"", ""}, {" ", other}, {"c2hvcnQ=", ""}, {other, "c2hvcnQ="}, {"***", ""}} {
		if _, err := newVault(keys[0], keys[1]); err == nil || keys[0] != "" && keys[0] != " " && strings.Contains(err.Error(), keys[0]) {
			t.Errorf("keys %q gave %v", keys, err)
		}
	}
}

// An address a user typed is checked, guarded and called without the white space
// around it. A null in the recording is an address the server refuses.
func TestTypedAddresses(t *testing.T) {
	recorded(t, "address", func(t *testing.T, line string, row *js.Object) {
		address, _ := row.Get("address").(string)
		called, valid := row.Get("called").(string)
		u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { greet(out) })
		route := u.route("openai", "", js.Obj("apiKey", "k", "baseURL", address))
		ch, err := u.prepare(t.Context(), ask(route), route)
		if !valid {
			if refused := refusalOf(t, err); refused.Type != "400" || refused.Message != "Invalid provider baseURL" {
				t.Errorf("%v for %s", err, line)
			}
			return
		}
		if err != nil {
			t.Errorf("%v for %s", err, line)
			return
		}
		// Not every runtime trims the address again.
		if base := ch.call.Route.Options.Get("baseURL"); base != called || ch.guarded != "typed.test" {
			t.Errorf("calls %q and guards %q for %s", base, ch.guarded, line)
		}
		if _, err := u.Call(t.Context(), ask(route), none); err != nil {
			t.Errorf("%v for %s", err, line)
		} else if got := "https://" + w.said[0].host + w.said[0].path; got != called+"/chat/completions" {
			t.Errorf("went to %s for %s", got, line)
		}
	})
}
