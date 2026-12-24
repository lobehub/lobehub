package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
)

type captured struct{ path, body, key, agent string }

func captureService(t *testing.T, status int) (*httptest.Server, string, func() []captured) {
	var mu sync.Mutex
	var seen []captured
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, captured{r.URL.RequestURI(), string(body), r.Header.Get("X-Api-Key"), r.Header.Get("User-Agent")})
		mu.Unlock()
		w.Header().Set("Location", "https://example.com/")
		w.WriteHeader(status)
	}))
	t.Cleanup(server.Close)
	ca := filepath.Join(t.TempDir(), "ca.pem")
	block := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	if err := os.WriteFile(ca, block, 0o600); err != nil {
		t.Fatal(err)
	}
	return server, ca, func() []captured { mu.Lock(); defer mu.Unlock(); return seen }
}

const good = `{"v":1,"op":"op_a","seq":4,"step":2,"call":1,"kind":"turn","version":"9.9.9","payload":{"model":"claude-sonnet-5-6","messages":[{"role":"user","content":"hi"}]},"route":{"provider":"lobehub","channelId":"c1","apiType":"anthropic","options":{"baseURL":"https://relay.test/x"}},"env":{"ANTHROPIC_BETA_HEADERS":null,"ANTHROPIC_ENABLE_INLINE_TOOLS":null}}`

func results(t *testing.T, output string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for line := range strings.Lines(output) {
		var result map[string]any
		if err := json.Unmarshal([]byte(line), &result); err != nil {
			t.Fatal(err)
		}
		out = append(out, result)
	}
	return out
}

func TestRefusesToRunWithoutCapture(t *testing.T) {
	var stderr bytes.Buffer
	if code := run(nil, strings.NewReader(good), io.Discard, &stderr); code != 1 || !strings.Contains(stderr.String(), "-capture") {
		t.Fatalf("exit %d: %s", code, &stderr)
	}
}

func TestSendsToTheCaptureServiceOnly(t *testing.T) {
	server, ca, seen := captureService(t, 400)
	var stdout bytes.Buffer
	if code := run([]string{"-capture", server.URL, "-ca", ca}, strings.NewReader(good), &stdout, io.Discard); code != 0 {
		t.Fatalf("exit %d: %s", code, &stdout)
	}
	requests := seen()
	if len(requests) != 1 {
		t.Fatalf("%d requests", len(requests))
	}
	want := captured{
		path:  "/go/op_a.4.1/relay.test/x/v1/messages",
		body:  `{"max_tokens":128000,"messages":[{"content":[{"cache_control":{"type":"ephemeral"},"text":"hi","type":"text"}],"role":"user"}],"model":"claude-sonnet-5-6","thinking":{"type":"adaptive","display":"summarized"},"stream":true}`,
		key:   "offline",
		agent: "lobehub/9.9.9",
	}
	if requests[0] != want {
		t.Fatalf("got  %+v\nwant %+v", requests[0], want)
	}
	result := results(t, stdout.String())[0]
	if sent := result["sent"].(map[string]any); result["status"] != "sent" || sent["url"] != "https://relay.test/x/v1/messages" {
		t.Fatalf("result %v", result)
	}
}

func TestOneBadCallDoesNotStopTheOthers(t *testing.T) {
	server, ca, seen := captureService(t, 400)
	lines := []string{
		good,
		`{broken`,
		strings.Replace(good, `"ANTHROPIC_BETA_HEADERS":null,`, "", 1),
		strings.Replace(good, `"apiType":"anthropic"`, `"apiType":"unknown"`, 1),
		strings.Replace(good, `"options":{`, `"options":{"apiKey":"sk-real",`, 1),
		strings.Replace(good, `"content":"hi"`, `"content":[{"type":"image_url","image_url":{"url":"https://a.test/i.png"}}]`, 1),
		good,
	}
	var stdout bytes.Buffer
	code := run([]string{"-capture", server.URL, "-ca", ca, "-concurrency", "3"}, strings.NewReader(strings.Join(lines, "\n")), &stdout, io.Discard)
	var statuses []string
	for _, result := range results(t, stdout.String()) {
		statuses = append(statuses, result["status"].(string))
	}
	if got := strings.Join(statuses, " "); code != 1 || got != "sent failed missing unsupported failed missing sent" {
		t.Fatalf("exit %d: %s\n%s", code, got, &stdout)
	}
	if strings.Contains(stdout.String(), "sk-real") || len(seen()) != 2 {
		t.Fatalf("%d requests, output %s", len(seen()), &stdout)
	}
}

func TestExitCodeForMissingInput(t *testing.T) {
	server, ca, _ := captureService(t, 400)
	line := strings.Replace(good, `"version":"9.9.9",`, "", 1)
	args := []string{"-capture", server.URL, "-ca", ca}
	if code := run(args, strings.NewReader(line), io.Discard, io.Discard); code != 2 {
		t.Fatalf("exit %d without a version", code)
	}
	if code := run(append(args, "-lobehub-version", "1.0.0"), strings.NewReader(line), io.Discard, io.Discard); code != 0 {
		t.Fatalf("exit %d with the version flag", code)
	}
}

func TestRedirectIsNotFollowed(t *testing.T) {
	server, ca, seen := captureService(t, 302)
	var stdout bytes.Buffer
	if code := run([]string{"-capture", server.URL, "-ca", ca}, strings.NewReader(good), &stdout, io.Discard); code != 1 || len(seen()) != 1 {
		t.Fatalf("exit %d, %d requests: %s", code, len(seen()), &stdout)
	}
}

// blob stores a noisy PNG and returns its name.
func blob(t *testing.T, dir string, width, height int, level png.CompressionLevel) string {
	t.Helper()
	m := image.NewNRGBA(image.Rect(0, 0, width, height))
	for i := range m.Pix {
		m.Pix[i] = uint8(i%251) | 0x80
	}
	var out bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: level}).Encode(&out, m); err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("%x", sha256.Sum256(out.Bytes()))
	if err := os.WriteFile(filepath.Join(dir, name), out.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return name
}

func TestOwnPictures(t *testing.T) {
	server, ca, seen := captureService(t, 400)
	blobs := t.TempDir()
	large, small := blob(t, blobs, 2500, 100, png.BestSpeed), blob(t, blobs, 30, 20, png.BestSpeed)
	// What LobeHub sent has the right size, or not.
	right, wrong := blob(t, blobs, 2000, 80, png.NoCompression), blob(t, blobs, 2000, 81, png.NoCompression)
	line := func(op, sent string) string {
		line := strings.Replace(good, `"content":"hi"`, `"content":[{"type":"image_url","image_url":{"url":"https://a.test/large"}},{"type":"image_url","image_url":{"url":"https://a.test/small"}}]`, 1)
		line = strings.Replace(line, "op_a", op, 1)
		return strings.TrimSuffix(line, "}") + `,"assets":{"https://a.test/large":{"source":{"blob":"` + large + `","mimeType":"image/png"}` + sent + `},"https://a.test/small":{"source":{"blob":"` + small + `","mimeType":"image/png"}}}}`
	}
	recorded := func(name string) string { return `,"sent":{"blob":"` + name + `","mimeType":"image/png"}` }
	input := strings.Join([]string{line("op_right", recorded(right)), line("op_wrong", recorded(wrong)), line("op_none", ""), good}, "\n")
	args := []string{"-capture", server.URL, "-ca", ca, "-blobs", blobs, "-concurrency", "1"}

	if code := run(args, strings.NewReader(input), io.Discard, io.Discard); code != 2 {
		t.Fatalf("exit %d without the recorded image", code)
	}
	before := seen()
	if len(before) != 3 || !strings.HasPrefix(before[0].path, "/go/op_right.4.1/") {
		t.Fatalf("%d requests", len(before))
	}
	var stdout bytes.Buffer
	if code := run(append(args, "-pictures", "own"), strings.NewReader(input), &stdout, io.Discard); code != 0 {
		t.Fatalf("exit %d: %s", code, &stdout)
	}
	after := seen()[3:]
	if len(after) != 4 || !strings.HasPrefix(after[0].path, "/go/op_right-own.4.1/") || after[0].body == before[0].body || after[0].body != after[1].body || after[3].body != before[2].body {
		t.Fatalf("%d requests", len(after))
	}
	type picture struct {
		Legacy, Own struct {
			Width, Height int
			Steps         []int
		}
		SameShape *bool
	}
	var got []string
	for text := range strings.Lines(stdout.String()) {
		var result struct {
			Op       string
			Pictures *struct {
				OnlyDifference *bool
				Difference     string
				Images         []picture
			}
		}
		if err := json.Unmarshal([]byte(text), &result); err != nil {
			t.Fatal(err)
		}
		if result.Pictures == nil {
			got = append(got, result.Op)
			continue
		}
		p := result.Pictures.Images[0]
		say := func(b *bool) string {
			if b == nil {
				return "unknown"
			}
			return fmt.Sprint(*b)
		}
		got = append(got, fmt.Sprintf("%s %d only %s same %s %d×%d %v %v", result.Op, len(result.Pictures.Images), say(result.Pictures.OnlyDifference), say(p.SameShape), p.Own.Width, p.Own.Height, p.Own.Steps, p.Legacy.Steps))
	}
	want := []string{"op_right 1 only true same true 2000×80 [0] [0]", "op_wrong 1 only true same false 2000×80 [0] []", "op_none 1 only unknown same unknown 2000×80 [0] []", "op_a"}
	if !slices.Equal(got, want) {
		t.Fatalf("got\n%s\n%s", strings.Join(got, "\n"), &stdout)
	}
}
