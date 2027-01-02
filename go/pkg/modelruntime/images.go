package modelruntime

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gen2brain/avif"
	_ "golang.org/x/image/webp"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func init() {
	// The other name that an AVIF can start with. A HEIC has it as well: sharp
	// also reads the size of one, and fails on its pixels.
	image.RegisterFormat("avif", "????ftypmif1", func(r io.Reader) (image.Image, error) { return avif.Decode(r) }, avif.DecodeConfig)
}

// Asset is a media file a conversion inlines.
type Asset struct {
	// Source is the file as downloaded.
	Source *Media
	// Sent is what the TypeScript runtime put in the request after resizing and
	// encoding the file. Only images over the limits differ from Source.
	Sent *Media
	// Head is the answer to the HEAD request that decides whether Gemini gets
	// the link or the content.
	Head *Head
	// Err is why the file could not be downloaded, ErrTooLarge when it exceeds the limit.
	Err error
}

// DownloadLimit is the largest file the TypeScript runtime downloads.
const DownloadLimit = 100 * megabyte

// ErrTooLarge marks a file over a download limit.
var ErrTooLarge = errors.New("the file is too large")

// Limits of an image that is sent as base64. A larger one is encoded again.
const (
	MaxImageEdge   = 2000
	MaxImageBase64 = 5 * megabyte
)

// Head describes a file by its response headers.
type Head struct {
	OK bool
	// Length is negative when the server did not state it.
	Length int64
	MIME   string
}

// Media is file content with its declared type.
type Media struct {
	MIME string
	Data []byte
}

// Use says what a conversion needs of a file.
type Use int

const (
	// Content is the file as it is.
	Content Use = iota
	// Picture is an image to inline: over the limits it needs Sent as well.
	Picture
	// Video is a file that has to be a video.
	Video
	// Headers is only what a HEAD request tells.
	Headers
)

// Need is a file as a conversion asks for it.
type Need struct {
	Use Use
	// Limit is the most bytes the file may have. Of a larger one there is only
	// ErrTooLarge: it must not get into memory.
	Limit int
	// Within is how long the download may take, 0 for as long as it needs.
	Within time.Duration
}

// Assets finds media by the URL in the message. A file it does not have is a
// missing input of the conversion.
type Assets interface {
	Asset(url string, need Need) (Asset, bool)
	// Inline finds the encoded form of an image over the limits that arrived as a data URI.
	Inline(mime string, data []byte) (Asset, bool)
}

// imageBudget is InlineImageBudgetOptions.
type imageBudget struct {
	lowWatermark    float64
	maxImage, total int
	// omitUnavailable puts a note in the place of an image that cannot be
	// downloaded or is over the download limit. Without it such an image ends
	// the call.
	omitUnavailable bool
	// within is how long the download of one image may take, 0 for as long as
	// it needs.
	within time.Duration
}

const megabyte = 1024 * 1024

var defaultImageBudget = imageBudget{lowWatermark: 0.6, maxImage: MaxImageBase64, total: 20 * megabyte}

const (
	omittedImage   = "[Image omitted: an earlier image was removed to keep the request within the size limit]"
	oversizedImage = "[Image omitted: the image is too large to send to the model]"
	// unavailableImage is UNAVAILABLE_IMAGE_PLACEHOLDER.
	unavailableImage = "[Image omitted: the image could not be downloaded]"
)

var webAddress = regexp.MustCompile(`(?i)^https?:`)

// hasRemoteImage finds an image that the upstream would have to download.
func hasRemoteImage(payload *js.Object) bool {
	messages, _ := js.AsArray(payload.Get("messages"))
	return slices.ContainsFunc(messages, func(message any) bool {
		parts, _ := js.AsArray(js.AsObject(message).Get("content"))
		return slices.ContainsFunc(parts, func(item any) bool {
			part := js.AsObject(item)
			return part.Get("type") == "image_url" && webAddress.MatchString(js.AsString(js.AsObject(part.Get("image_url")).Get("url")))
		})
	})
}

type inlineImage struct{ mime, data string }

func isRemoteURL(u string) bool {
	u = strings.ToLower(u[:min(len(u), 8)])
	return strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://")
}

// FitsInline reports whether the TypeScript runtime sends an image as it is.
// Formats sharp reads and this process cannot measure count as changed.
func FitsInline(raw []byte) bool {
	if width, height, ok := ImageSize(raw); ok {
		return max(width, height) <= MaxImageEdge && base64.StdEncoding.EncodedLen(len(raw)) <= MaxImageBase64
	}
	switch kind := sniffType(raw); {
	case kind == "" && !bytes.Contains(raw[:min(len(raw), 4096)], []byte("<svg")), kind == "image/bmp":
		return true // sharp fails on it too, and the original is kept
	}
	return false
}

// ImageSize reads the size from the start of a file. Of a PNG only the header
// counts: image/png also refuses one for what follows, and sharp does not.
func ImageSize(raw []byte) (width, height int, ok bool) {
	if len(raw) >= 24 && bytes.HasPrefix(raw, []byte("\x89PNG\r\n\x1a\n")) && string(raw[12:16]) == "IHDR" {
		return int(binary.BigEndian.Uint32(raw[16:])), int(binary.BigEndian.Uint32(raw[20:])), true
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(raw))
	return config.Width, config.Height, err == nil
}

func (c *conversion) resolveImage(uri string, budget imageBudget) (*inlineImage, error) {
	var asset Asset
	var found bool
	var original inlineImage
	var raw []byte
	name := uri
	if mime, data, ok := splitDataURI(uri); ok {
		original = inlineImage{mime, data}
		raw = decodeBase64(data)
		if c.Assets != nil {
			asset, found = c.Assets.Inline(mime, raw)
		}
		name = "data:" + mime
	} else if isRemoteURL(uri) {
		if !isURL(uri) {
			return nil, undownloaded(errors.New("Fetch failed: Invalid URL"), DownloadLimit, "ProviderBizError")
		}
		if c.Assets != nil {
			asset, found = c.Assets.Asset(uri, Need{Use: Picture, Limit: DownloadLimit, Within: budget.within})
		}
		if asset.Err != nil {
			return nil, undownloaded(asset.Err, DownloadLimit, "ProviderBizError")
		}
		if !found || asset.Source == nil && asset.Sent == nil {
			c.lack("assets[%s]", uri)
			return nil, nil
		}
		if asset.Source != nil {
			raw = asset.Source.Data
			original = inlineImage{FileType(asset.Source.MIME, raw), base64.StdEncoding.EncodeToString(raw)}
		}
	} else {
		return nil, nil
	}
	if found && asset.Sent != nil {
		return &inlineImage{asset.Sent.MIME, base64.StdEncoding.EncodeToString(asset.Sent.Data)}, nil
	}
	if !FitsInline(raw) {
		c.lack("assets[%s].sent", name)
	}
	return &original, nil
}

// undownloaded is the error of a runtime whose file did not arrive.
func undownloaded(err error, limit int, kind string) error {
	if errors.Is(err, ErrTooLarge) {
		return tooLarge(limit)
	}
	return &RefusedError{Type: kind, Message: err.Error()}
}

const inputTooLarge = "InputFileTooLarge"

func tooLarge(limit int) error {
	return &RefusedError{Type: inputTooLarge, Message: "Remote binary exceeds the " + strconv.Itoa(limit) + "-byte download limit"}
}

// inlineImages is inlineImagesWithinBudget.
func (c *conversion) inlineImages(messages []any, budget imageBudget) ([]any, error) {
	calls := map[string]bool{}
	for _, item := range messages {
		for _, call := range toolCalls(js.AsObject(item)) {
			calls[js.AsString(js.AsObject(call).Get("id"))] = true
		}
	}
	type reference struct{ message, part, anchor int }
	var refs []reference
	var users []int
	anchor := -1
	for i, item := range messages {
		message := js.AsObject(item)
		if message.Get("role") == "user" {
			anchor = i
			users = append(users, i)
		}
		id := js.AsString(message.Get("tool_call_id"))
		if message.Get("role") == "tool" && (id == "" || !calls[id]) {
			continue
		}
		parts, _ := js.AsArray(message.Get("content"))
		for j, part := range parts {
			if js.AsObject(part).Get("type") == "image_url" {
				refs = append(refs, reference{i, j, anchor})
			}
		}
	}
	if len(refs) == 0 {
		return messages, nil
	}

	images := make([]*inlineImage, len(refs))
	slots := make([]imageSlot, len(refs))
	unavailable, oversized := map[int]bool{}, map[int]bool{}
	for i, ref := range refs {
		parts, _ := js.AsArray(js.AsObject(messages[ref.message]).Get("content"))
		uri := js.AsString(js.AsObject(js.AsObject(parts[ref.part]).Get("image_url")).Get("url"))
		var err error
		if images[i], err = c.resolveImage(uri, budget); err != nil {
			if !budget.omitUnavailable {
				return nil, err
			}
			var refused *RefusedError
			if errors.As(err, &refused) && refused.Type == inputTooLarge {
				oversized[i] = true
			} else {
				unavailable[i] = true
			}
		} else if images[i] != nil && len(images[i].data) > budget.maxImage {
			oversized[i] = true
		}
		slots[i] = imageSlot{message: ref.message, anchor: ref.anchor}
		if images[i] != nil && !oversized[i] {
			slots[i].bytes = len(images[i].data)
		}
	}
	omitted := planImageOmissions(slots, users, budget)

	out := slices.Clone(messages)
	for i, ref := range refs {
		img := images[i]
		if img == nil && !omitted[i] && !unavailable[i] && !oversized[i] {
			continue
		}
		part := textBlock(omittedImage)
		if unavailable[i] {
			part = textBlock(unavailableImage)
		} else if oversized[i] {
			part = textBlock(oversizedImage)
		} else if !omitted[i] {
			part = js.Obj("image_url", js.Obj("url", "data:"+img.mime+";base64,"+img.data), "type", "image_url")
		}
		message := js.AsObject(out[ref.message])
		if out[ref.message] == messages[ref.message] {
			parts, _ := js.AsArray(message.Get("content"))
			message = message.With("content", slices.Clone(parts))
			out[ref.message] = message
		}
		parts, _ := js.AsArray(message.Get("content"))
		parts[ref.part] = part
	}
	return out, nil
}

type imageSlot struct{ bytes, message, anchor int }

// planImageOmissions replays the conversation and drops the oldest images each
// time the kept total passes the budget, so appending never restores one.
func planImageOmissions(slots []imageSlot, users []int, budget imageBudget) map[int]bool {
	omitted := map[int]bool{}
	var kept []int
	keptBytes := 0
	target := float64(budget.total) * budget.lowWatermark
	trim := func(message, anchor int) {
		if keptBytes <= budget.total {
			return
		}
		for k := 0; k < len(kept) && float64(keptBytes) > target; {
			slot := slots[kept[k]]
			if slot.message == message || slot.message == anchor {
				k++
				continue
			}
			keptBytes -= slot.bytes
			omitted[kept[k]] = true
			kept = slices.Delete(kept, k, k+1)
		}
	}
	for start, user := 0, 0; start < len(slots) || user < len(users); {
		if user < len(users) && (start >= len(slots) || users[user] < slots[start].message) {
			trim(users[user], users[user])
			user++
			continue
		}
		if user < len(users) && users[user] == slots[start].message {
			user++
		}
		message, anchor := slots[start].message, slots[start].anchor
		for ; start < len(slots) && slots[start].message == message; start++ {
			kept = append(kept, start)
			keptBytes += slots[start].bytes
		}
		trim(message, anchor)
	}
	return omitted
}
