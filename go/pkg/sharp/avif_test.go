package sharp

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"testing"

	"github.com/gen2brain/avif"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// tenBits is an AVIF of 128×64 pixels with 10 bits a sample.
const tenBits = "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAmAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAACAAAAAQAAAABBwaXhpAAAAAAMKCgoAAAAMYXYxQ4EATAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAubWRhdAoLAgAABVl//jV84CAyFxAAnQEFliiggAAEB+5FKyIy8CmGjzCs"

func recordedAVIF(t *testing.T, name string) modelruntime.Media {
	t.Helper()
	var source modelruntime.Media
	recorded(t, func(row *js.Object) {
		if js.AsString(row.Get("name")) == name {
			source = sourceOf(t, row)
		}
	})
	if source.Data == nil {
		t.Fatalf("no %s", name)
	}
	return source
}

// The original is kept when sharp fails, and the provider decides what to do.
func TestAVIFThatSharpRefuses(t *testing.T) {
	whole := recordedAVIF(t, "avif 4:2:0 to 100").Data
	if _, step, err := Fit(modelruntime.Media{MIME: "image/avif", Data: whole}, 100, 1<<20); err != nil || step != 0 {
		t.Fatal(step, err)
	}
	deep, err := base64.StdEncoding.DecodeString(tenBits)
	if err != nil {
		t.Fatal(err)
	}
	pixels := bytes.Index(whole, []byte("mdat")) + 4
	blank := bytes.Clone(whole)
	for i := range blank[pixels:][:40] {
		blank[pixels+i] ^= 0x55
	}
	for name, data := range map[string][]byte{
		"10 bits":           deep,
		"animation":         bytes.Replace(whole, []byte("ftypavif"), []byte("ftypavis"), 1),
		"half":              whole[:len(whole)/2],
		"without a picture": blank,
	} {
		if out, step, err := Fit(modelruntime.Media{MIME: "image/avif", Data: data}, 100, 1<<20); err == nil || step != Untouched || out.MIME != "image/avif" || !bytes.Equal(out.Data, data) {
			t.Errorf("%s: %s, step %d, %v", name, out.MIME, step, err)
		}
	}
}

// Some files have both a still image and frames. sharp takes the still one.
func TestAVIFWithFrames(t *testing.T) {
	frame := image.NewNRGBA(image.Rect(0, 0, 300, 200))
	for i := range frame.Pix {
		frame.Pix[i] = 255
	}
	var out bytes.Buffer
	if err := avif.EncodeAll(&out, &avif.AVIF{Image: []image.Image{frame, frame, frame}, Delay: []float64{0.1, 0.1, 0.1}}); err != nil {
		t.Fatal(err)
	}
	for _, brand := range []string{"avif", "mif1"} {
		data := bytes.Clone(out.Bytes())
		copy(data[8:], brand)
		if out, step, err := Fit(modelruntime.Media{MIME: "image/avif", Data: data}, 100, 1<<20); err != nil || step != 0 || out.MIME != "image/png" {
			t.Errorf("%s: %s, step %d, %v", brand, out.MIME, step, err)
		}
	}
}

// The colors below an alpha channel come from the decoder multiplied with it.
func TestClearAVIF(t *testing.T) {
	out, _, err := Fit(recordedAVIF(t, "clear avif to 100"), 100, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	clear, err := png.Decode(bytes.NewReader(out.Data))
	if err != nil {
		t.Fatal(err)
	}
	if out, _, err = Fit(recordedAVIF(t, "opaque avif with alpha to 100"), 100, 1<<20); err != nil {
		t.Fatal(err)
	}
	full, err := png.Decode(bytes.NewReader(out.Data))
	if err != nil {
		t.Fatal(err)
	}
	a, b := clear.(*image.NRGBA), full.(*image.NRGBA)
	for i := 0; i < len(a.Pix); i += 4 {
		if a.Pix[i+3] < 64 {
			continue
		}
		for k := range 3 {
			if d := int(a.Pix[i+k]) - int(b.Pix[i+k]); d < -12 || d > 12 {
				t.Fatalf("pixel %d is %v, not %v", i/4, a.Pix[i:][:4], b.Pix[i:][:4])
			}
		}
	}
}
