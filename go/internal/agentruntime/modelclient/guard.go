package modelclient

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"syscall"
	"time"
)

// policy says which addresses a connection may go to. It is SSRFOptions.
type policy struct {
	allow, deny  []netip.Prefix
	allowPrivate bool
	// lookup resolves a name, for tests.
	lookup func(ctx context.Context, network, host string) ([]netip.Addr, error)
}

// linkLocal is where cloud metadata services live, in every form an address
// can be written. Even a deployment that lets users name private endpoints
// must not hand them a path there.
var linkLocal = prefixes([]string{"169.254.0.0/16", "fe80::/10", "64:ff9b::a9fe:0/112", "64:ff9b:1::/48"})

// notPublic are the ranges ipaddr.js does not call unicast. Of IPv6 only
// 2000::/3 is public at all.
var notPublic = prefixes([]string{
	"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
	"192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16", "192.175.48.0/24", "198.18.0.0/15",
	"198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
	"2001::/23", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20",
})

var publicIPv6 = netip.MustParsePrefix("2000::/3")

// prefixes reads addresses and ranges. What is neither is ignored.
func prefixes(entries []string) []netip.Prefix {
	var out []netip.Prefix
	for _, entry := range entries {
		if prefix, err := netip.ParsePrefix(entry); err == nil {
			out = append(out, prefix.Masked())
		} else if address, err := netip.ParseAddr(entry); err == nil {
			out = append(out, netip.PrefixFrom(address, address.BitLen()))
		}
	}
	return out
}

func within(list []netip.Prefix, address netip.Addr) bool {
	return slices.ContainsFunc(list, func(p netip.Prefix) bool { return p.Contains(address) })
}

func (p *policy) allows(address netip.Addr) bool {
	// ::ffff:10.0.0.1 is the same destination as 10.0.0.1.
	address = address.WithZone("").Unmap()
	if within(p.allow, address) {
		return true
	}
	if !p.allowPrivate && (within(notPublic, address) || address.Is6() && !publicIPv6.Contains(address)) {
		return false
	}
	return !within(p.deny, address)
}

// blockedError is a connection the policy refused.
type blockedError struct{ host string }

func (e *blockedError) Error() string { return "the address of " + e.host + " is not allowed" }

// vet resolves a host and refuses it when any of its addresses is refused.
func (p *policy) vet(ctx context.Context, host string) error {
	if address, err := netip.ParseAddr(host); err == nil {
		if !p.allows(address) {
			return &blockedError{host}
		}
		return nil
	}
	lookup := p.lookup
	if lookup == nil {
		lookup = net.DefaultResolver.LookupNetIP
	}
	found, err := lookup(ctx, "ip", host)
	if err != nil {
		return err
	}
	for _, address := range found {
		if !p.allows(address) {
			return &blockedError{host}
		}
	}
	return nil
}

// dial connects under the policy. The check before looks at every address of
// the name. The one at the socket is what holds when the name resolves
// differently a moment later.
func (p *policy) dial(ctx context.Context, network, target string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, connectTime)
	defer cancel()
	host, _, err := net.SplitHostPort(target)
	if err != nil {
		return nil, err
	}
	if err := p.vet(ctx, host); err != nil {
		return nil, err
	}
	dialer := net.Dialer{KeepAlive: keepAlive, Control: func(_, address string, _ syscall.RawConn) error {
		to, err := netip.ParseAddrPort(address)
		if err != nil {
			return err
		}
		if !p.allows(to.Addr()) {
			return &blockedError{host}
		}
		return nil
	}}
	return dialer.DialContext(ctx, network, target)
}

const (
	connectTime = 10 * time.Second
	keepAlive   = 30 * time.Second
)

// guard applies a policy to every request, each hop of a redirect included.
type guard struct {
	policy *policy
	// direct dials under the policy. open goes through the proxy, where the
	// socket says nothing about the target, so the name is checked instead.
	direct, open http.RoundTripper
	proxied      func(*http.Request) bool
}

func (g *guard) RoundTrip(request *http.Request) (*http.Response, error) {
	if g.proxied == nil || !g.proxied(request) {
		return g.direct.RoundTrip(request)
	}
	if err := g.policy.vet(request.Context(), request.URL.Hostname()); err != nil {
		if request.Body != nil {
			_ = request.Body.Close()
		}
		return nil, err
	}
	return g.open.RoundTrip(request)
}

func blockedHost(err error) (string, bool) {
	var blocked *blockedError
	if errors.As(err, &blocked) {
		return blocked.host, true
	}
	return "", false
}

func splitList(text string) []string {
	var out []string
	for _, item := range strings.Split(text, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}
