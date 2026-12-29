package modelclient

import (
	"errors"
	"math"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// retry is what a vendor's library does about one request.
type retry struct {
	client modelruntime.Client
	// most is how often it repeats, negative for the library's own default.
	most   int
	now    func() time.Time
	random func() float64
}

// attempts is how often a request is sent at most.
func (r retry) attempts() int {
	repeats := 0
	switch r.client {
	case modelruntime.OpenAIClient, modelruntime.AnthropicClient:
		repeats = 2
		if r.most >= 0 {
			repeats = r.most
		}
	case modelruntime.AWSClient:
		repeats = 2
	case modelruntime.AzureClient:
		repeats = 3
	}
	// The other runtimes only listen when there must be no repeats.
	if r.most == 0 {
		repeats = 0
	}
	return 1 + repeats
}

// next says whether to send again after the attempt numbered tried, and when.
// Either answer or err is set.
func (r retry) next(tried int, answer *http.Response, err error) (time.Duration, bool) {
	if r.client == modelruntime.HuggingFaceClient {
		// It repeats at once and for as long as the service is loading a model. A
		// second in between spares the service and changes nothing else.
		return time.Second, answer != nil && answer.StatusCode == http.StatusServiceUnavailable
	}
	if tried >= r.attempts() {
		return 0, false
	}
	switch r.client {
	case modelruntime.AWSClient:
		return r.aws(tried, answer, err)
	case modelruntime.AzureClient:
		return r.azure(tried, answer, err)
	}
	return r.sdk(tried, answer)
}

// sdk is the rule the OpenAI and Anthropic libraries share.
func (r retry) sdk(tried int, answer *http.Response) (time.Duration, bool) {
	backoff := time.Duration(min(0.5*math.Pow(2, float64(tried-1)), 8) * (1 - r.random()*0.25) * float64(time.Second))
	if answer == nil {
		return backoff, true
	}
	status := answer.StatusCode
	if status >= 200 && status < 300 {
		return 0, false
	}
	switch answer.Header.Get("X-Should-Retry") {
	case "true":
	case "false":
		return 0, false
	default:
		if status != 408 && status != 409 && status != 429 && status < 500 {
			return 0, false
		}
	}
	wait := math.NaN()
	if text := answer.Header.Get("Retry-After-Ms"); text != "" {
		wait = parseFloat(text)
	}
	if text := answer.Header.Get("Retry-After"); text != "" && (math.IsNaN(wait) || wait == 0) {
		if wait = parseFloat(text) * 1000; math.IsNaN(wait) {
			wait = parseDate(text) - float64(r.now().UnixMilli())
			if math.IsNaN(wait) {
				wait = 0 // setTimeout takes NaN as no delay
			}
		}
	}
	switch {
	case math.IsNaN(wait), r.client == modelruntime.AnthropicClient && !(wait > 0 && wait < 60_000):
		return backoff, true
	}
	return milliseconds(wait), true
}

var leadingNumber = regexp.MustCompile(`^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`)

// parseFloat reads the number a text starts with, NaN when there is none.
func parseFloat(text string) float64 {
	n, err := strconv.ParseFloat(leadingNumber.FindString(js.Trim(text)), 64)
	if err != nil {
		return math.NaN()
	}
	return n
}

// parseDate reads a date in milliseconds, NaN when it is none.
func parseDate(text string) float64 {
	if at, err := http.ParseTime(text); err == nil {
		return float64(at.UnixMilli())
	}
	return js.ParseDate(text)
}

func milliseconds(n float64) time.Duration {
	return time.Duration(max(0, min(n, math.MaxInt32)) * float64(time.Millisecond))
}

// aws is the standard mode of the AWS SDK.
func (r retry) aws(tried int, answer *http.Response, err error) (time.Duration, bool) {
	base := 50.0
	switch {
	case answer == nil:
		if !unreachable(err) {
			return 0, false
		}
	case answer.StatusCode == http.StatusTooManyRequests, awsThrottled(answer):
		base = 1000
	case answer.StatusCode != 500 && answer.StatusCode != 502 && answer.StatusCode != 503 && answer.StatusCode != 504:
		return 0, false
	}
	wait := math.Floor(r.random() * min(base*math.Pow(2, float64(tried-1)), 20_000))
	if answer != nil {
		if hint := r.awsHint(answer.Header); hint > 0 {
			wait = max(wait, min(hint, wait+5000))
		}
	}
	return milliseconds(wait), true
}

func awsThrottled(answer *http.Response) bool {
	name, _, _ := strings.Cut(answer.Header.Get("X-Amzn-Errortype"), ":")
	switch name {
	case "BandwidthLimitExceeded", "EC2ThrottledException", "LimitExceededException", "PriorRequestNotComplete",
		"ProvisionedThroughputExceededException", "RequestLimitExceeded", "RequestThrottled", "RequestThrottledException",
		"SlowDown", "ThrottledException", "Throttling", "ThrottlingException", "TooManyRequestsException", "TransactionInProgressException":
		return answer.StatusCode >= 400
	}
	return false
}

// awsHint is the delay in milliseconds an AWS service asks for.
func (r retry) awsHint(header http.Header) float64 {
	if n, err := strconv.ParseFloat(header.Get("X-Amz-Retry-After"), 64); err == nil {
		return n
	}
	text := header.Get("Retry-After")
	if n, err := strconv.ParseFloat(text, 64); err == nil {
		return n * 1000
	}
	if at := parseDate(text); !math.IsNaN(at) {
		return at - float64(r.now().UnixMilli())
	}
	return 0
}

// azure is the default pipeline of @azure-rest/core-client.
func (r retry) azure(tried int, answer *http.Response, err error) (time.Duration, bool) {
	if answer == nil {
		if !unreachable(err) {
			return 0, false
		}
	} else {
		status := answer.StatusCode
		if status == 429 || status == 503 {
			for _, name := range []string{"Retry-After-Ms", "X-Ms-Retry-After-Ms"} {
				if n, err := strconv.ParseFloat(answer.Header.Get(name), 64); err == nil {
					return milliseconds(n), true
				}
			}
			if text := answer.Header.Get("Retry-After"); text != "" {
				if n, err := strconv.ParseFloat(text, 64); err == nil {
					return milliseconds(n * 1000), true
				}
				if at := parseDate(text); !math.IsNaN(at) {
					return milliseconds(at - float64(r.now().UnixMilli())), true
				}
			}
		}
		if status != 408 && (status < 500 || status == 501 || status == 505) {
			return 0, false
		}
	}
	most := min(1000*math.Pow(2, float64(tried-1)), 64_000)
	return milliseconds(most/2 + math.Floor(r.random()*(most/2+1))), true
}

// unreachable reports the network errors both libraries name: refused, reset,
// timed out, no route and no such host.
func unreachable(err error) bool {
	for _, code := range []error{
		syscall.ECONNREFUSED, syscall.ECONNRESET, syscall.EPIPE, syscall.ETIMEDOUT, syscall.EHOSTUNREACH, syscall.ENETUNREACH,
	} {
		if errors.Is(err, code) {
			return true
		}
	}
	var missing *net.DNSError
	var late interface{ Timeout() bool }
	return errors.As(err, &missing) || errors.As(err, &late) && late.Timeout()
}
