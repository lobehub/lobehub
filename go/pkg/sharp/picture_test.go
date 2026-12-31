package sharp

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"maps"
	"math/rand/v2"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/gen2brain/webp"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func number(value any) int { n, _ := value.(float64); return int(n) }

// recorded calls check with every line that scripts/record-images.mts wrote.
func recorded(t *testing.T, check func(row *js.Object)) {
	t.Helper()
	text, err := os.ReadFile("testdata/images.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(text)) {
		row, err := js.Parse(line)
		if err != nil {
			t.Fatal(err)
		}
		// The race detector needs minutes for the large images. So
		// the Go CI runs them without it.
		if row := js.AsObject(row); !raced || !row.Has("drawing") {
			check(row)
		}
	}
}

// sourceOf gives the image of a line, which may have to be drawn.
func sourceOf(t *testing.T, row *js.Object) modelruntime.Media {
	t.Helper()
	source := modelruntime.Media{MIME: js.AsString(row.Get("mime"))}
	if row.Has("drawing") {
		source.Data = drawing(t, js.AsObject(row.Get("drawing")))
		return source
	}
	data, err := base64.StdEncoding.DecodeString(js.AsString(row.Get("source")))
	if err != nil {
		t.Fatal(err)
	}
	source.Data = data
	return source
}

// drawing makes the same images as draw in scripts/record-images.mts.
func drawing(t testing.TB, row *js.Object) []byte {
	width, height, channels, seed := number(row.Get("width")), number(row.Get("height")), number(row.Get("channels")), number(row.Get("seed"))
	random := func(n int) int {
		seed = seed * 48_271 % 2_147_483_647
		return seed % n
	}
	m := image.NewNRGBA(image.Rect(0, 0, width, height))
	set := func(x, y, r, g, b int) {
		if x < width && y < height {
			copy(m.Pix[y*m.Stride+4*x:], []byte{byte(r), byte(g), byte(b), 255})
		}
	}
	if row.Get("look") == "screen" {
		for y := range height {
			for x := range width {
				if x < width/5 {
					set(x, y, 32, 34, 40)
				} else {
					set(x, y, 250, 250, 252)
				}
			}
		}
		for top := 4; top < height; top += 18 {
			end, color := random(width), [][3]int{{36, 41, 47}, {3, 102, 214}, {215, 58, 73}}[random(3)]
			for left := 8; left < end; left += 7 {
				if random(6) == 0 {
					continue
				}
				letter := random(1 << 30)
				for i := range 30 {
					if letter>>i&1 == 1 {
						set(left+i%5, top+i/5*2, color[0], color[1], color[2])
						set(left+i%5, top+i/5*2+1, color[0], color[1], color[2])
					}
				}
			}
		}
	} else {
		across := width>>4 + 2
		grid := make([]int, across*(height>>4+2)*3)
		for i := range grid {
			grid[i] = 40 + random(180)
		}
		for y := range height {
			for x := range width {
				a, b, grain := x&15, y&15, random(9)-4
				var color [3]int
				for k := range color {
					at := func(i, j int) int { return grid[((y>>4+j)*across+x>>4+i)*3+k] }
					color[k] = (at(0, 0)*(16-a)*(16-b)+at(1, 0)*a*(16-b)+at(0, 1)*(16-a)*b+at(1, 1)*a*b)>>8 + grain
				}
				set(x, y, color[0], color[1], color[2])
			}
		}
	}
	if channels == 4 {
		for y := range height {
			for x := range width {
				m.Pix[y*m.Stride+4*x+3] = byte(255 - x*256/width)
			}
		}
	}
	var out bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&out, m); err != nil {
		t.Fatal(err)
	}
	// sharp drew the recorded ones, and states a density in every PNG.
	data := out.Bytes()
	stated := []byte("\x00\x00\x00\x09pHYs\x00\x00\x03\xe8\x00\x00\x03\xe8\x01\xb5\x7b\x52\x6b")
	return slices.Concat(data[:33], stated, data[33:])
}

// exact tells whether the result has the bytes of sharp. A JPEG and an AVIF are
// decoded with other rounding, and a lossy WebP with a filter that libwebp leaves out when
// the image becomes much smaller.
func exact(t *testing.T, source modelruntime.Media, size image.Point) bool {
	config, format, err := configOf(source.Data)
	if err != nil {
		t.Fatal(err)
	}
	whole := image.Pt(config.Width, config.Height)
	if turn := orientation(source.Data); turn >= 5 && turn <= 8 {
		size.X, size.Y = size.Y, size.X
	}
	lossless := bytes.Contains(source.Data[:min(len(source.Data), 1000)], []byte("VP8L"))
	return format != "jpeg" && format != "avif" && (format != "webp" || lossless || size.X >= whole.X*3/4 || size.Y >= whole.Y*3/4)
}

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func TestImagesLikeSharp(t *testing.T) {
	recorded(t, func(row *js.Object) {
		name, want := js.AsString(row.Get("name")), js.AsObject(row.Get("out"))
		source := sourceOf(t, row)
		out, step, err := Fit(source, number(row.Get("maxLongEdge")), number(row.Get("maxBase64Bytes")))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			return
		}
		m, err := Decode(out.Data)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			return
		}
		size := m.Bounds().Size()
		if out.MIME != want.Get("mime") || size != image.Pt(number(want.Get("width")), number(want.Get("height"))) || bytes.Equal(out.Data, source.Data) != want.Get("same") {
			t.Errorf("%s: %s %v, not %s %v×%v", name, out.MIME, size, want.Get("mime"), want.Get("width"), want.Get("height"))
		}
		bytes := number(want.Get("bytes"))
		if exact(t, source, size) {
			if digest(out.Data) != want.Get("sha256") {
				t.Errorf("%s: other bytes, %d instead of %d; the same pixels: %v", name, len(out.Data), bytes, digest(plain(rasterOf(m, true).narrow).Pix) == want.Get("pixels"))
			}
		} else if difference := max(len(out.Data)-bytes, bytes-len(out.Data)); difference > 20 && difference*50 > bytes {
			t.Errorf("%s: %d bytes instead of %d", name, len(out.Data), bytes)
		}
		if want.Has("density") && out.MIME == "image/png" && float64(density(out.Data)) != want.Get("density") {
			t.Errorf("%s: %d pixels per meter, not %v", name, density(out.Data), want.Get("density"))
		}
		// The size of the recorded image gives away the step sharp stopped at.
		if steps := Steps(source, number(row.Get("maxLongEdge")), js.AsString(want.Get("mime")), size); want.Get("same") != (step == Untouched) || step != Untouched && !slices.Contains(steps, step) {
			t.Errorf("%s: step %d, not one of %v", name, step, steps)
		}
		if strings.Contains(name, "step") || strings.Contains(name, "ladder") || strings.Contains(name, "too many") {
			return // noise
		}
		if !want.Get("same").(bool) {
			m = plain(rasterOf(m, true).narrow) // with the chroma that sharp reads
		}
		// One pixel of an image that is not flat may be further away.
		tolerance := 5
		if strings.Contains(name, " to ") {
			tolerance = 16
		}
		colors, _ := js.AsArray(want.Get("colors"))
		for i, at := range [][2]float64{{0.25, 0.25}, {0.75, 0.25}, {0.25, 0.75}, {0.75, 0.75}} {
			got := color.NRGBAModel.Convert(m.At(m.Bounds().Min.X+int(float64(size.X)*at[0]), m.Bounds().Min.Y+int(float64(size.Y)*at[1]))).(color.NRGBA)
			expected, _ := js.AsArray(colors[i])
			for k, value := range []uint8{got.R, got.G, got.B, got.A} {
				if difference := int(value) - number(expected[k]); difference < -tolerance || difference > tolerance {
					t.Errorf("%s: quarter %d is %v, not %v", name, i, got, expected)
					break
				}
			}
		}
	})
}

// The bytes must not depend on what else a worker does.
func TestSameBytesAtOnce(t *testing.T) {
	var group sync.WaitGroup
	recorded(t, func(row *js.Object) {
		source := sourceOf(t, row)
		edge, limit := number(row.Get("maxLongEdge")), number(row.Get("maxBase64Bytes"))
		if len(source.Data) > 1_000_000 {
			return
		}
		group.Go(func() {
			first, _, err := Fit(source, edge, limit)
			for range 3 {
				group.Go(func() {
					if again, _, _ := Fit(source, edge, limit); err != nil || !bytes.Equal(again.Data, first.Data) {
						t.Errorf("%s: two results, %v", js.AsString(row.Get("name")), err)
					}
				})
			}
		})
	})
	group.Wait()
}

// moving is an animation with one frame, a whole WebP file.
func moving(width, height, x int, frame []byte) []byte {
	three := func(n int) []byte { return []byte{byte(n), byte(n >> 8), byte(n >> 16)} }
	m, _ := Decode(frame)
	size := m.Bounds().Size()
	out := append([]byte("RIFF\x00\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x02\x00\x00\x00"), append(three(width-1), three(height-1)...)...)
	out = binary.LittleEndian.AppendUint32(append(out, "ANMF"...), uint32(16+len(frame)-12))
	out = append(append(out, three(x/2)...), three(0)...)
	out = append(append(append(out, three(size.X-1)...), three(size.Y-1)...), 0, 0, 0, 0)
	out = append(out, frame[12:]...)
	binary.LittleEndian.PutUint32(out[4:], uint32(len(out)-8))
	return out
}

func TestBrokenImages(t *testing.T) {
	var small bytes.Buffer
	if err := png.Encode(&small, image.NewGray(image.Rect(0, 0, 3000, 2))); err != nil {
		t.Fatal(err)
	}
	whole := small.Bytes()
	huge := bytes.Clone(whole)
	binary.BigEndian.PutUint32(huge[16:], 60_000)
	binary.BigEndian.PutUint32(huge[20:], 60_000)
	binary.BigEndian.PutUint32(huge[29:], crc32.ChecksumIEEE(huge[12:29]))
	var still bytes.Buffer
	if err := webp.Encode(&still, image.NewNRGBA(image.Rect(0, 0, 8, 8)), webp.Options{Lossless: true}); err != nil {
		t.Fatal(err)
	}
	frame := still.Bytes()
	if m, err := Decode(moving(20, 10, 4, frame)); err != nil || m.Bounds().Size() != image.Pt(20, 10) {
		t.Fatal(err)
	}
	// Only the first header was checked, so a second one has no say.
	if m, err := Decode(append(moving(8, 8, 0, frame)[:30], moving(1<<24, 1<<24, 0, frame)[12:]...)); err != nil || m.Bounds().Size() != image.Pt(8, 8) {
		t.Error(err)
	}
	for name, data := range map[string][]byte{
		"nothing": nil, "text": []byte("hello"), "svg": []byte("<svg/>"), "cut": whole[:len(whole)/2], "huge": huge, "no avif": []byte("\x00\x00\x00\x20ftypavif\x00\x00\x00\x00"),
		"huge moving": moving(60_000, 60_000, 0, frame), "beyond the format": moving(1<<24, 1<<24, 0, frame), "frame outside": moving(8, 8, 4, frame),
		"webp": []byte("RIFF\x10\x00\x00\x00WEBPVP8X\xff\xff\xff\xff"),
	} {
		source := modelruntime.Media{MIME: "image/png", Data: data}
		if out, step, err := Fit(source, 100, 100); err == nil || step != Untouched || !bytes.Equal(out.Data, data) || out.MIME != "image/png" {
			t.Errorf("%s: %v", name, err)
		} else if errors.Is(err, errPixels) != strings.HasPrefix(name, "huge") {
			t.Errorf("%s: %v", name, err)
		}
	}
	// Nothing in a file may take the worker down.
	recorded(t, func(row *js.Object) {
		data, _ := base64.StdEncoding.DecodeString(js.AsString(row.Get("source")))
		if len(data) == 0 || len(data) > 20_000 {
			return
		}
		random := rand.New(rand.NewPCG(1, uint64(len(data))))
		for range 40 {
			broken := bytes.Clone(data)
			for range 1 + random.IntN(8) {
				broken[random.IntN(min(len(broken), 400))] = byte(random.Uint32())
			}
			orientation(broken)
			density(broken)
			gifHasAlpha(broken)
			newConversion(profileOf(broken))
			if config, _, err := configOf(broken); err != nil || config.Width*config.Height > 1_000_000 {
				continue
			}
			func() {
				defer func() {
					// A PNG that is broken further on ends this way too, with an error of its own.
					if mistake, ok := recover().(runtime.Error); ok {
						t.Error(mistake)
					}
				}()
				if m, err := open(broken); err == nil {
					m.fit(20)
				}
			}()
		}
	})
}

// BenchmarkFit makes large images of about 12 million pixels fit.
func BenchmarkFit(b *testing.B) {
	recipe := func(look string, channels int) *js.Object {
		row, err := js.Parse(fmt.Sprintf(`{"look":%q,"width":4000,"height":3000,"channels":%d,"seed":7}`, look, channels))
		if err != nil {
			b.Fatal(err)
		}
		return js.AsObject(row)
	}
	files := map[string][]byte{"screen.png": drawing(b, recipe("screen", 3)), "clear.png": drawing(b, recipe("screen", 4)), "photo.png": drawing(b, recipe("photo", 3))}
	photo, err := png.Decode(bytes.NewReader(files["photo.png"]))
	if err != nil {
		b.Fatal(err)
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, photo, &jpeg.Options{Quality: 85}); err != nil {
		b.Fatal(err)
	}
	files["photo.jpeg"] = bytes.Clone(out.Bytes())
	out.Reset()
	if err := webp.Encode(&out, photo, webp.Options{Quality: 80}); err != nil {
		b.Fatal(err)
	}
	files["photo.webp"] = out.Bytes()
	for _, name := range slices.Sorted(maps.Keys(files)) {
		_, format, _ := strings.Cut(name, ".")
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				if _, step, err := Fit(modelruntime.Media{MIME: "image/" + format, Data: files[name]}, 2000, 1<<30); err != nil || step != 0 {
					b.Fatal(step, err)
				}
			}
		})
	}
}
