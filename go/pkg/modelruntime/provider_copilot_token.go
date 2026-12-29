package modelruntime

import (
	"context"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const copilotTokenURL = "https://api.github.com/copilot_internal/v2/token"

// TokenSource supplies the bearer token of a subscription: ChatGPT, SuperGrok or
// GitHub Copilot. The caller puts the token in Route.APIKey.
type TokenSource interface {
	// Token returns a token that is still valid, renewing it when it has to.
	Token(ctx context.Context) (string, error)
	// Invalidate drops a token the vendor refused, so that the next call renews it.
	Invalidate(token string)
}

// CopilotTokens exchanges one GitHub token for Copilot's short-lived ones.
type CopilotTokens struct {
	// GitHubToken is a personal access token or the token of an OAuth login.
	GitHubToken string
	// Kept is a Copilot token stored by an earlier login, used until it expires.
	Kept        string
	KeptExpires time.Time
	Client      *http.Client
	Now         func() time.Time

	mu      sync.Mutex
	token   string
	expires time.Time
}

// Token implements TokenSource. Calls at the same time share one exchange.
func (t *CopilotTokens) Token(ctx context.Context) (string, error) {
	now := time.Now
	if t.Now != nil {
		now = t.Now
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.Kept != "" {
		t.token, t.expires, t.Kept = t.Kept, t.KeptExpires, ""
	}
	if t.token != "" && now().Before(t.expires.Add(-5*time.Minute)) {
		return t.token, nil
	}
	if t.GitHubToken == "" {
		return "", &Failure{
			Type: "InvalidGithubCopilotToken",
			Detail: js.Obj("error", js.Obj("message", "GitHub Personal Access Token or OAuth token is required"),
				"errorType", "InvalidGithubCopilotToken"),
		}
	}
	token, expires, err := t.exchange(ctx)
	if err != nil {
		return "", err
	}
	t.token, t.expires = token, expires
	return token, nil
}

// Invalidate implements TokenSource.
func (t *CopilotTokens) Invalidate(token string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.token == token {
		t.token = ""
	}
}

func (t *CopilotTokens) exchange(ctx context.Context) (string, time.Time, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, copilotTokenURL, nil)
	if err != nil {
		return "", time.Time{}, err
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Authorization", "Token "+t.GitHubToken)
	request.Header.Set("User-Agent", "LobeChat/1.0")
	client := t.Client
	if client == nil {
		client = http.DefaultClient
	}
	answer, err := client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return "", time.Time{}, ctx.Err()
		}
		return "", time.Time{}, copilotRefused(js.Obj(), "TypeError", "fetch failed")
	}
	defer func() { _ = answer.Body.Close() }()
	switch status := answer.StatusCode; {
	case status == http.StatusUnauthorized:
		return "", time.Time{}, exchangeRefused("InvalidGithubCopilotToken", "Invalid GitHub Personal Access Token")
	case status == http.StatusForbidden:
		return "", time.Time{}, exchangeRefused("PermissionDenied", "No GitHub Copilot subscription or access denied")
	case status < 200 || status > 299:
		return "", time.Time{}, exchangeRefused("ProviderBizError", "Token exchange failed: "+answer.Status)
	}
	data, err := io.ReadAll(io.LimitReader(answer.Body, megabyte))
	if err != nil {
		return "", time.Time{}, err
	}
	value, err := js.Parse(decodeText(data))
	if err != nil {
		return "", time.Time{}, copilotRefused(js.Obj(), "SyntaxError", err.Error())
	}
	token, expires := maybe(value, "token"), maybe(value, "expires_at")
	seconds, ok := expires.(float64)
	if !js.Truthy(token) || !ok {
		return "", time.Time{}, exchangeRefused("ProviderBizError", "Invalid token response format")
	}
	return js.ToString(token), time.UnixMilli(int64(seconds * 1000)), nil
}

func exchangeRefused(kind, message string) *Failure {
	return copilotRefused(js.Obj("error", js.Obj("message", message), "errorType", kind), "", "")
}

// copilotRefused is an error of the exchange, which the runtime reports like one of the model.
func copilotRefused(cause *js.Object, name, message string) *Failure {
	return &Failure{Type: "ProviderBizError", Name: name, Message: message, Detail: js.Obj(
		"endpoint", copilotBase, "error", cause, "errorType", "ProviderBizError", "provider", "githubcopilot",
	)}
}

// CopilotRetry decides whether a refused Copilot call is made again.
type CopilotRetry struct {
	limited   int
	refreshed bool
}

// Next says what to do about a refused call: whether to call again, after how
// long, and whether to renew the token first. renewable is false without a
// GitHub token to exchange.
func (r *CopilotRetry) Next(status int, renewable bool) (again bool, wait time.Duration, renew bool) {
	switch {
	case status == http.StatusUnauthorized && !r.refreshed && renewable:
		r.refreshed = true
		return true, 0, true
	case status == http.StatusTooManyRequests && r.limited < 3:
		r.limited++
		return true, time.Second << r.limited, false
	}
	return false, 0, false
}
