package request

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelbank"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Statuses of a result.
const (
	Sent        = "sent"        // the capture service has the request
	Missing     = "missing"     // the input lacks something the request depends on
	Refused     = "refused"     // LobeHub refuses the call too, before sending anything
	Unsupported = "unsupported" // this route is not ported yet
	Failed      = "failed"      // bad input, or the capture service did not take it
)

// Result is one line of the output file. The request itself is written by the
// capture service, which receives the original bytes.
type Result struct {
	V       int             `json:"v"`
	Engine  string          `json:"engine"`
	Line    int             `json:"line"`
	Commit  string          `json:"commit,omitempty"`
	Op      string          `json:"op,omitempty"`
	Seq     int64           `json:"seq"`
	Step    int64           `json:"step"`
	Call    int64           `json:"call"`
	Kind    string          `json:"kind,omitempty"`
	Route   json.RawMessage `json:"route,omitempty"`
	Status  string          `json:"status"`
	Request *SentRequest    `json:"sent,omitempty"`
	Missing []string        `json:"missing"`
	Error   *Failure        `json:"error,omitempty"`
	// Pictures compares the images this process encoded with LobeHub's.
	Pictures *Pictures `json:"pictures,omitempty"`
}

// SentRequest identifies the request the capture service should hold.
type SentRequest struct {
	// URL is the upstream address the request was built for.
	URL    string `json:"url"`
	Bytes  int    `json:"bytes"`
	SHA256 string `json:"sha256"`
}

// Failure explains a result without a request.
type Failure struct {
	Type    string `json:"type,omitempty"`
	Message string `json:"message"`
}

// Config sets up a run.
type Config struct {
	// Capture is the base address of the capture service. It is the only host
	// a run connects to.
	Capture *url.URL
	// RootCAs trusts the certificate of the capture service.
	RootCAs *x509.CertPool
	Blobs   string
	Catalog *modelbank.Catalog
	// Version is used for lines that do not name LobeHub's version.
	Version     string
	Concurrency int
	// OwnPictures encodes images over the limits instead of taking the bytes
	// LobeHub sent.
	OwnPictures bool
}

// Run converts and sends every call in input order of the output. A failing
// call never stops the others; the error reports trouble with the files.
func Run(ctx context.Context, config Config, in io.Reader, out io.Writer) (map[string]int, error) {
	sender := NewSender(config)
	counts := map[string]int{}
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	err := EachLine(in, config.Concurrency, func(line string, number int) Result {
		return sender.Send(ctx, line, number)
	}, func(result Result) error {
		counts[result.Status]++
		return encoder.Encode(result)
	})
	return counts, err
}

// Sender converts single calls and sends them to the capture service.
type Sender struct {
	Config
	client *http.Client
}

func NewSender(config Config) *Sender { return &Sender{config, config.client()} }

// EachLine works on several lines at once and hands the results over in the
// order of the lines. It goes on after an error and returns the first one.
func EachLine[T any](in io.Reader, concurrency int, work func(line string, number int) T, take func(T) error) error {
	pending := make(chan chan T, max(1, concurrency)-1)
	readErr := make(chan error, 1)
	go func() {
		defer close(pending)
		reader := bufio.NewReaderSize(in, 1<<20)
		for number := 1; ; number++ {
			line, err := reader.ReadString('\n')
			if strings.TrimSpace(line) != "" {
				done := make(chan T, 1)
				pending <- done
				go func() { done <- work(line, number) }()
			}
			if err != nil {
				if !errors.Is(err, io.EOF) {
					readErr <- err
				}
				return
			}
		}
	}()
	var writeErr error
	for done := range pending {
		if err := take(<-done); err != nil && writeErr == nil {
			writeErr = err
		}
	}
	select {
	case err := <-readErr:
		return err
	default:
		return writeErr
	}
}

func (config Config) client() *http.Client {
	host := config.Capture.Host
	if config.Capture.Port() == "" {
		port := "443"
		if config.Capture.Scheme == "http" {
			port = "80"
		}
		host = net.JoinHostPort(config.Capture.Hostname(), port)
	}
	var dialer net.Dialer
	return &http.Client{
		Timeout: time.Minute,
		// Without a proxy or redirects, no request can leave for another host.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				if address != host {
					return nil, fmt.Errorf("refusing to connect to %s", address)
				}
				return dialer.DialContext(ctx, network, address)
			},
			DisableCompression:  true,
			ForceAttemptHTTP2:   true,
			MaxIdleConnsPerHost: max(1, config.Concurrency),
			TLSClientConfig:     &tls.Config{RootCAs: config.RootCAs},
		},
	}
}

// Send works on the call that one line of input describes.
func (config *Sender) Send(ctx context.Context, line string, number int) (result Result) {
	result = Result{V: 1, Engine: "go", Line: number, Missing: []string{}}
	fail := func(status, kind, message string) {
		result.Status, result.Error = status, &Failure{Type: kind, Message: message}
	}
	defer func() {
		if cause := recover(); cause != nil {
			fail(Failed, "panic", fmt.Sprint(cause))
		}
	}()
	in, err := ParseInput(line, config.Blobs)
	if in != nil {
		result.Commit, result.Op, result.Kind = in.Commit, in.Op, in.Kind
		result.Seq, result.Step, result.Call = in.Seq, in.Step, in.Call
		result.Route = in.route
	}
	var incomplete *modelruntime.MissingError
	if errors.As(err, &incomplete) {
		result.Status, result.Missing = Missing, incomplete.Inputs
		return result
	}
	if err != nil {
		fail(Failed, "input", err.Error())
		return result
	}
	id := in.ID()
	request, err := config.convert(in)
	if config.OwnPictures {
		id = in.Op + ownSuffix + strings.TrimPrefix(id, in.Op)
		request, result.Pictures, err = config.compare(line, request, err)
	}
	var (
		missing     *modelruntime.MissingError
		refused     *modelruntime.RefusedError
		unsupported *modelruntime.UnsupportedError
	)
	switch {
	case errors.As(err, &missing):
		result.Status, result.Missing = Missing, missing.Inputs
	case errors.As(err, &refused):
		fail(Refused, refused.Type, refused.Message)
	case errors.As(err, &unsupported):
		fail(Unsupported, "", unsupported.What)
	case err != nil:
		fail(Failed, "convert", err.Error())
	default:
		if err := config.send(ctx, id, request); err != nil {
			fail(Failed, "capture", err.Error())
			return result
		}
		digest := sha256.Sum256(request.Body)
		result.Status = Sent
		result.Request = &SentRequest{URL: request.URL, Bytes: len(request.Body), SHA256: hex.EncodeToString(digest[:])}
	}
	return result
}

func (config Config) convert(in *Input) (*modelruntime.Request, error) {
	call := &in.Request
	call.Catalog = config.Catalog
	if call.Version == "" {
		call.Version = config.Version
	}
	return modelruntime.Convert(call)
}

// captureURL places the upstream address behind the capture service.
func captureURL(capture *url.URL, id, target string) (string, error) {
	_, rest, ok := strings.Cut(target, "://")
	if !ok || strings.HasPrefix(rest, "/") {
		return "", fmt.Errorf("cannot capture %q", target)
	}
	return strings.TrimSuffix(capture.String(), "/") + "/go/" + id + "/" + rest, nil
}

func (config *Sender) send(ctx context.Context, id string, request *modelruntime.Request) error {
	target, err := captureURL(config.Capture, id, request.URL)
	if err != nil {
		return err
	}
	r, err := http.NewRequestWithContext(ctx, request.Method, target, bytes.NewReader(request.Body))
	if err != nil {
		return err
	}
	// Go adds its own user-agent unless the field is set.
	r.Header["User-Agent"] = []string{""}
	for _, header := range request.Headers {
		r.Header.Set(header.Name, header.Value)
	}
	response, err := config.client.Do(r)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<20))
	if response.StatusCode != http.StatusBadRequest {
		return fmt.Errorf("the capture service answered %d, want 400", response.StatusCode)
	}
	return nil
}

// recordedRoute keeps the parts of the route the comparison groups by.
func recordedRoute(route *js.Object) json.RawMessage {
	out := js.Obj()
	for _, key := range []string{"provider", "routerId", "pool", "channelId", "apiType", "model", "authKind"} {
		if value := route.Get(key); !js.IsUndefined(value) {
			out.Set(key, value)
		}
	}
	return json.RawMessage(js.Stringify(out))
}
