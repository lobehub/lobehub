package sharp

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// A PNG that is read row by row must give the bytes of sharp as well.
func TestRowsLikeSharp(t *testing.T) {
	defer func(from int64) { rowsFrom = from }(rowsFrom)
	kinds := map[[2]byte]int{}
	recorded(t, func(row *js.Object) {
		source := sourceOf(t, row)
		edge, limit := number(row.Get("maxLongEdge")), number(row.Get("maxBase64Bytes"))
		rowsFrom = 1 << 40
		whole, step, err := Fit(source, edge, limit)
		if !bytes.HasPrefix(source.Data, []byte("\x89PNG")) || source.Data[28] != 0 || err != nil {
			return
		}
		rowsFrom = 0
		read, same, err := Fit(source, edge, limit)
		if err != nil || same != step || !bytes.Equal(read.Data, whole.Data) {
			t.Errorf("%s: step %d instead of %d, %v", js.AsString(row.Get("name")), same, step, err)
		}
		kinds[[2]byte(source.Data[24:26])]++
	})
	if len(kinds) != 15 {
		t.Errorf("only %d of 15 types of a PNG: %v", len(kinds), kinds)
	}
}

func TestBrokenRows(t *testing.T) {
	defer func(from int64) { rowsFrom = from }(rowsFrom)
	rowsFrom = 0
	var out bytes.Buffer
	m := image.NewNRGBA(image.Rect(0, 0, 300, 200))
	for i := range m.Pix {
		m.Pix[i] = byte(i * i >> 7)
	}
	if err := png.Encode(&out, m); err != nil {
		t.Fatal(err)
	}
	whole := out.Bytes()
	if _, step, err := Fit(modelruntime.Media{MIME: "image/png", Data: whole}, 100, 1<<20); err != nil || step != 0 {
		t.Fatal(step, err)
	}
	for at := 33; at < len(whole)-12; at += 1 + len(whole)/200 {
		flipped := bytes.Clone(whole)
		flipped[at] ^= 0x55
		for name, data := range map[string][]byte{"cut": whole[:at], "flipped": flipped} {
			if kept, step, err := Fit(modelruntime.Media{MIME: "image/png", Data: data}, 100, 1<<20); err == nil || step != Untouched || !bytes.Equal(kept.Data, data) {
				t.Errorf("%s at %d: step %d, %v", name, at, step, err)
			}
		}
	}
}

// bilevel is a PNG of one bit a pixel with nothing on it.
func bilevel(t *testing.T, width, height int) []byte {
	t.Helper()
	// All rows are the same, so image/png need not hold them.
	var out bytes.Buffer
	white := image.Rect(0, 0, width, height)
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&out, &blank{white}); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// Sharp takes 16383 pixels squared and nothing more.
func TestLargeImages(t *testing.T) {
	if raced {
		t.Skip("takes minutes with the race detector")
	}
	var photo bytes.Buffer
	plane := image.NewYCbCr(image.Rect(0, 0, 12_000, 9_000), image.YCbCrSubsampleRatio420)
	for y := range 9_000 {
		row := plane.Y[y*plane.YStride:][:12_000]
		for x := range row {
			row[x] = byte(x/100 + y/90)
		}
	}
	if err := jpeg.Encode(&photo, plane, &jpeg.Options{Quality: 50}); err != nil {
		t.Fatal(err)
	}
	plane = nil
	limit := bilevel(t, 0x3fff, 0x3fff)
	for _, c := range []struct {
		name, mime string
		data       []byte
		size       image.Point
		memory     uint64
	}{
		{"photo", "image/jpeg", photo.Bytes(), image.Pt(2000, 1500), 256 << 20},
		{"limit", "image/png", limit, image.Pt(2000, 2000), 64 << 20},
	} {
		source := modelruntime.Media{MIME: c.mime, Data: c.data}
		if modelruntime.FitsInline(source.Data) {
			t.Errorf("%s: it fits", c.name)
		}
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		out, step, err := Fit(source, modelruntime.MaxImageEdge, modelruntime.MaxImageBase64)
		runtime.ReadMemStats(&after)
		if err != nil || step != 0 || out.MIME != c.mime {
			t.Errorf("%s: %s, step %d, %v", c.name, out.MIME, step, err)
			continue
		}
		if config, _, err := image.DecodeConfig(bytes.NewReader(out.Data)); err != nil || image.Pt(config.Width, config.Height) != c.size {
			t.Errorf("%s: %v %v", c.name, config, err)
		}
		if used := after.TotalAlloc - before.TotalAlloc; used > c.memory {
			t.Errorf("%s: %d MiB were allocated", c.name, used>>20)
		}
	}
	over := slices.Clone(limit)
	binary.BigEndian.PutUint32(over[16:], 0x4000)
	binary.BigEndian.PutUint32(over[29:], crc32.ChecksumIEEE(over[12:29]))
	if _, step, err := Fit(modelruntime.Media{MIME: "image/png", Data: over}, 2000, 1<<20); !errors.Is(err, errPixels) || step != Untouched {
		t.Errorf("step %d, %v", step, err)
	}
}

// Large images wait for each other, small ones do not.
func TestRoom(t *testing.T) {
	header := func(width, height int, mode string) []byte {
		data := bilevel(t, 1, 1)
		data = append(data[:33], data[bytes.Index(data, []byte("IDAT"))-4:]...)
		binary.BigEndian.PutUint32(data[16:], uint32(width))
		binary.BigEndian.PutUint32(data[20:], uint32(height))
		data[24], data[25] = 8, 6
		if strings.Contains(mode, "interlaced") {
			data[28] = 1
		}
		if strings.Contains(mode, "deep") {
			data[24] = 16
		}
		binary.BigEndian.PutUint32(data[29:], crc32.ChecksumIEEE(data[12:29]))
		return data
	}
	room := NewRoom()
	enter := func(data []byte) func() {
		ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
		defer cancel()
		leave, err := room.Enter(ctx, data)
		if err != nil {
			return nil
		}
		return leave
	}
	small, large := header(1200, 900, ""), header(12_000, 9000, "deep interlaced")
	first, second := enter(small), enter(small)
	if first == nil || second == nil {
		t.Fatal("two small images do not go together")
	}
	if enter(small) != nil || enter(large) != nil {
		t.Error("too many images at once")
	}
	first()
	if enter(large) != nil {
		t.Error("a large image shares the memory")
	}
	second()
	if first = enter(large); first == nil {
		t.Fatal("nobody uses the memory, but there is none")
	}
	if enter(small) != nil {
		t.Error("a large image shares the memory")
	}
	first()
	// Read by rows it is no large one any more.
	first, second = enter(header(12_000, 9000, "")), enter(small)
	if first == nil || second == nil {
		t.Error("rows take too much")
	}
	if got := memoryOf(large); got != 8*12_000*9000+140*2000*1500 {
		t.Errorf("%d bytes", got)
	}
}

type blank struct{ size image.Rectangle }

func (b *blank) ColorModel() color.Model { return color.Palette{color.Black, color.White} }
func (b *blank) Bounds() image.Rectangle { return b.size }
func (b *blank) At(int, int) color.Color { return color.White }

func (b *blank) ColorIndexAt(int, int) uint8 { return 1 }
