package provider

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Compares the token exchange and the calls made again with the TypeScript
// runtime, recorded by loop/scripts/record-copilot.mts.
func TestCopilotAccounts(t *testing.T) {
	data, err := os.ReadFile("testdata/copilot.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	lines := bufio.NewScanner(bytes.NewReader(data))
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		value, err := js.Parse(lines.Text())
		if err != nil {
			t.Fatal(err)
		}
		sample := js.AsObject(value)
		key := js.AsString(sample.Get("key"))
		t.Run(key, func(t *testing.T) { replayCopilot(t, sample, key) })
	}
}

func replayCopilot(t *testing.T, sample *js.Object, key string) {
	now := time.UnixMilli(1_766_491_724_000)
	var requests, waits []any
	answers := map[bool][]any{}
	answers[true], _ = js.AsArray(sample.Get("tokens"))
	answers[false], _ = js.AsArray(sample.Get("chats"))
	client := &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		exchange := strings.Contains(r.URL.String(), "copilot_internal")
		seen := []any{r.Method, r.URL.String(), r.Header.Get("Authorization")}
		if exchange {
			seen = append(seen, r.Header.Get("Accept"), r.Header.Get("User-Agent"))
		}
		requests = append(requests, seen)
		reply := js.AsObject(answers[exchange][0])
		if len(answers[exchange]) > 1 {
			answers[exchange] = answers[exchange][1:]
		}
		status := int(reply.Get("status").(float64))
		if status == 0 {
			return nil, errors.New("connection refused")
		}
		kind := "text/event-stream"
		if status != http.StatusOK {
			kind = "application/json"
		}
		return &http.Response{
			StatusCode: status, Status: strconv.Itoa(status) + " " + js.AsString(reply.Get("statusText")),
			Header: http.Header{"Content-Type": {kind}}, Body: io.NopCloser(strings.NewReader(js.AsString(reply.Get("body")))),
		}, nil
	})}
	account := js.AsObject(sample.Get("account"))
	tokens := &CopilotTokens{GitHubToken: key, Client: client, Now: func() time.Time { return now }}
	if account != nil {
		tokens.Kept = js.AsString(account.Get("bearerToken"))
		tokens.KeptExpires = time.UnixMilli(int64(account.Get("bearerTokenExpiresAt").(float64)))
	}

	results, _ := js.AsArray(sample.Get("results"))
	for index, want := range results {
		text, failure := callCopilot(t, client, tokens, func(wait time.Duration) {
			waits = append(waits, float64(wait.Milliseconds()))
			now = now.Add(wait)
		})
		got := any(text)
		if failure != nil {
			thrown := js.Undefined
			if failure.Name != "" {
				thrown = []any{failure.Name, failure.Message}
			}
			got = js.Obj("failure", failure.Detail, "thrown", thrown)
			if kind := js.AsObject(js.AsObject(want).Get("failure")).Get("errorType"); kind != failure.Type {
				t.Errorf("call %d fails with %s, want %v", index, failure.Type, kind)
			}
		}
		if got, want := string(js.Stringify(got)), string(js.Stringify(want)); got != want {
			t.Errorf("call %d: %s\nwant %s", index, got, want)
		}
	}
	for name, got := range map[string][]any{"requests": requests, "waits": waits} {
		want, _ := js.AsArray(sample.Get(name))
		if got, want := js.Stringify(slices.Concat([]any{}, got)), js.Stringify(want); !bytes.Equal(got, want) {
			t.Errorf("%s: %s\nwant %s", name, got, want)
		}
	}
}

func callCopilot(t *testing.T, client *http.Client, tokens *CopilotTokens, sleep func(time.Duration)) (string, *Failure) {
	var retry CopilotRetry
	for {
		token, err := tokens.Token(context.Background())
		var failure *Failure
		if errors.As(err, &failure) {
			return "", failure
		}
		if err != nil {
			t.Fatal(err)
		}
		request, err := Convert(&Call{
			Route:   Route{Provider: "githubcopilot", APIType: APITypeOf("githubcopilot"), APIKey: token, AccountToken: tokens.GitHubToken},
			Payload: js.Obj("messages", []any{js.Obj("content", "hi", "role", "user")}, "model", "gpt-4.1"),
		})
		if err != nil {
			t.Fatal(err)
		}
		sent, err := http.NewRequest(request.Method, request.URL, bytes.NewReader(request.Body))
		if err != nil {
			t.Fatal(err)
		}
		for _, header := range request.Headers {
			sent.Header.Set(header.Name, header.Value)
		}
		answer, err := client.Do(sent)
		if err != nil {
			return "", request.ConnectionFailure(err)
		}
		var text strings.Builder
		_, err = request.Read(context.Background(), answer, ReadOptions{}, func(event Event) error {
			text.WriteString("id: " + event.ID + "\nevent: " + event.Type + "\ndata: " + string(js.Stringify(event.Data)) + "\n\n")
			return nil
		})
		if err == nil {
			return text.String(), nil
		}
		if !errors.As(err, &failure) {
			t.Fatal(err)
		}
		again, wait, renew := retry.Next(failure.Status, tokens.GitHubToken != "")
		if !again {
			return "", failure
		}
		if renew {
			tokens.Invalidate(token)
		}
		if wait > 0 {
			sleep(wait)
		}
	}
}
