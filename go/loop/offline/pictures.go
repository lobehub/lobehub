package offline

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"image"
	"slices"
	"sync"

	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/loop/picture"
	"github.com/lobehub/lobehub/go/loop/provider"
)

// ownSuffix is added to the op in the capture URL, so that both runs of a call
// can be kept.
const ownSuffix = "-own"

// Pictures tells whether the images encoded here are the only difference to
// the request with LobeHub's.
type Pictures struct {
	// OnlyDifference is absent when the request with LobeHub's images could not
	// be built; Difference says why, or where else the requests differ.
	OnlyDifference *bool     `json:"onlyDifference,omitempty"`
	Difference     string    `json:"difference,omitempty"`
	Images         []Picture `json:"images"`
}

// Picture is one image over the limits.
type Picture struct {
	Source Image  `json:"source"`
	Legacy *Image `json:"legacy,omitempty"`
	Own    Image  `json:"own"`
	// SameShape is set when both have the same type and size.
	SameShape *bool `json:"sameShape,omitempty"`
	// Kept says that this process sends the image as it is, and why: "memory"
	// when it takes more than this process allows, "pixels" when it has more
	// than sharp allows as well, and "unreadable". Error has the words.
	Kept  string `json:"kept,omitempty"`
	Error string `json:"error,omitempty"`

	legacy, own provider.Media
}

// Image describes the bytes of an image.
type Image struct {
	SHA256 string `json:"sha256"`
	MIME   string `json:"mimeType"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Bytes  int    `json:"bytes"`
	// Steps are where the encoder may have stopped: 0 is the first try in the
	// original format, 1 to 5 are the smaller WebP versions. Those with the same
	// size cannot be told apart in LobeHub's image.
	Steps []int `json:"steps,omitempty"`
}

func describeImage(m provider.Media) Image {
	digest := sha256.Sum256(m.Data)
	out := Image{SHA256: hex.EncodeToString(digest[:]), MIME: m.MIME, Bytes: len(m.Data)}
	out.Width, out.Height, _ = provider.ImageSize(m.Data)
	return out
}

// room limits how many images are in memory at once.
var room = picture.NewRoom()

// ownPictures answers like the worker does: from the downloaded file alone.
type ownPictures struct {
	*assets
	mu   sync.Mutex
	made map[string]*Picture
	list []*Picture
}

func (o *ownPictures) Asset(url string, need provider.Need) (provider.Asset, bool) {
	asset, found := o.load(url)
	if need.Use != provider.Picture || !found {
		return asset, found
	}
	legacy := asset.Sent
	asset.Sent = nil
	if asset.Source != nil {
		source := provider.Media{MIME: provider.FileType(asset.Source.MIME, asset.Source.Data), Data: asset.Source.Data}
		asset.Sent = o.fit(source, legacy)
	}
	return asset, asset.Source != nil
}

func (o *ownPictures) Inline(mime string, data []byte) (provider.Asset, bool) {
	recorded, _ := o.assets.Inline(mime, data)
	sent := o.fit(provider.Media{MIME: mime, Data: data}, recorded.Sent)
	return provider.Asset{Sent: sent}, sent != nil
}

func (o *ownPictures) fit(source provider.Media, legacy *provider.Media) *provider.Media {
	if provider.FitsInline(source.Data) {
		return nil
	}
	described := describeImage(source)
	key := described.MIME + " " + described.SHA256
	o.mu.Lock()
	defer o.mu.Unlock()
	if made := o.made[key]; made != nil {
		return &made.own
	}
	leave, _ := room.Enter(context.Background(), source.Data)
	own, step, err := picture.Fit(source, provider.MaxImageEdge, provider.MaxImageBase64)
	leave()
	p := &Picture{Source: described, Own: describeImage(own), own: own}
	if err != nil {
		p.Kept, p.Error = picture.Why(err), err.Error()
	}
	if step != picture.Untouched {
		p.Own.Steps = []int{step}
	}
	if legacy != nil {
		sent := describeImage(*legacy)
		sent.Steps = picture.Steps(source, provider.MaxImageEdge, sent.MIME, image.Pt(sent.Width, sent.Height))
		same := sent.MIME == p.Own.MIME && sent.Width == p.Own.Width && sent.Height == p.Own.Height
		p.Legacy, p.SameShape, p.legacy = &sent, &same, *legacy
	}
	o.made[key], o.list = p, append(o.list, p)
	return &p.own
}

// compare converts the call again with images encoded here. The first request
// has those LobeHub sent.
func (config Config) compare(line string, legacy *provider.Request, failure error) (*provider.Request, *Pictures, error) {
	in, err := ParseInput(line, config.Blobs)
	if err != nil {
		return nil, nil, err
	}
	own := &ownPictures{assets: in.Request.Assets.(*assets), made: map[string]*Picture{}}
	in.Request.Assets = own
	request, err := config.convert(in)
	if len(own.list) == 0 {
		return request, nil, err
	}
	report := &Pictures{}
	for _, p := range own.list {
		report.Images = append(report.Images, *p)
	}
	switch {
	case failure != nil:
		report.Difference = "no request with LobeHub's images: " + failure.Error()
	case err == nil:
		report.Difference = own.difference(legacy, request)
		only := report.Difference == ""
		report.OnlyDifference = &only
	}
	return request, report, err
}

// difference is the first place where two requests differ in more than the
// images, empty when there is none.
func (o *ownPictures) difference(legacy, own *provider.Request) string {
	if legacy.Method != own.Method || legacy.URL != own.URL || !slices.Equal(legacy.Headers, own.Headers) {
		return "address or headers"
	}
	if bytes.Equal(legacy.Body, own.Body) {
		return ""
	}
	a, err := js.Parse(string(legacy.Body))
	if err != nil {
		return err.Error()
	}
	b, err := js.Parse(string(own.Body))
	if err != nil {
		return err.Error()
	}
	d := &differ{data: map[[2]string]bool{}}
	for _, p := range o.list {
		if p.Legacy != nil {
			before, after := base64.StdEncoding.EncodeToString(p.legacy.Data), base64.StdEncoding.EncodeToString(p.own.Data)
			d.data[[2]string{p.Legacy.MIME + "," + before, p.Own.MIME + "," + after}] = true
		}
	}
	// What is written again has to be what was read, or the comparison of the
	// values proves nothing about the bytes.
	if !bytes.Equal([]byte(js.Stringify(a)), legacy.Body) || !bytes.Equal([]byte(js.Stringify(b)), own.Body) {
		return "the bodies are not plain JSON"
	}
	return d.first(a, b, "body")
}

type differ struct{ data map[[2]string]bool }

func (d *differ) first(a, b any, at string) string {
	if x, ok := js.AsArray(a); ok {
		y, ok := js.AsArray(b)
		if !ok || len(x) != len(y) {
			return at
		}
		for i := range x {
			if found := d.first(x[i], y[i], fmt.Sprintf("%s[%d]", at, i)); found != "" {
				return found
			}
		}
		return ""
	}
	if x := js.AsObject(a); x != nil {
		y := js.AsObject(b)
		if y == nil || !slices.Equal(names(x), names(y)) {
			return at
		}
		swapped := d.source(x, y)
		for key, value := range x.All() {
			if swapped && (key == "media_type" || key == "data") {
				continue
			}
			if found := d.first(value, y.Get(key), at+"."+key); found != "" {
				return found
			}
		}
		return ""
	}
	if a == b {
		return ""
	}
	return at
}

func names(o *js.Object) []string {
	out := make([]string, 0, o.Len())
	for key := range o.All() {
		out = append(out, key)
	}
	return out
}

// source reports whether two objects hold the two versions of one image.
func (d *differ) source(a, b *js.Object) bool {
	name := func(o *js.Object) string {
		kind, data := js.AsString(o.Get("media_type")), js.AsString(o.Get("data"))
		if kind == "" || data == "" {
			return ""
		}
		return kind + "," + data
	}
	return d.data[[2]string{name(a), name(b)}]
}
