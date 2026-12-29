package sharp

import (
	"context"
	"errors"
	"image"
	"image/color"
	"runtime/debug"

	"golang.org/x/sync/semaphore"

	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const (
	// mostPixels is the limit of sharp.
	mostPixels = 0x3fff * 0x3fff
	// mostMemory is what one image may take while it is read. Nearly all of the
	// formats stay below it with as many pixels as sharp allows.
	mostMemory = 3 << 29
	// sharedMemory is what all of them take together. One that needs more gets
	// all of it, and nothing else is read meanwhile.
	sharedMemory = 1 << 30
	// atOnce is for the processor, not for the memory.
	atOnce = 2
)

// rowsFrom is the memory from which on a PNG is read row by row.
var rowsFrom int64 = 64 << 20

var (
	errPixels = errors.New("the image has too many pixels")
	errMemory = errors.New("the image takes too much memory")
)

// Why says in a word why Fit kept an image. sharp has the same limit for the
// pixels, but none for the memory.
func Why(err error) string {
	switch {
	case errors.Is(err, errMemory):
		return "memory"
	case errors.Is(err, errPixels):
		return "pixels"
	}
	return "unreadable"
}

// Room limits the memory and the time that images take in a process.
type Room struct{ places, memory *semaphore.Weighted }

// NewRoom gives a room without images.
func NewRoom() *Room {
	return &Room{semaphore.NewWeighted(atOnce), semaphore.NewWeighted(sharedMemory)}
}

// Enter waits until there is room to Fit an image. The caller leaves when it
// does not hold on to anything but the result.
func (r *Room) Enter(ctx context.Context, data []byte) (leave func(), err error) {
	size := min(memoryOf(data), sharedMemory)
	if err := r.memory.Acquire(ctx, size); err != nil {
		return nil, err
	}
	if err := r.places.Acquire(ctx, 1); err != nil {
		r.memory.Release(size)
		return nil, err
	}
	return func() {
		if size > sharedMemory/2 {
			// The next image must find the memory free, and the machine as well.
			debug.FreeOSMemory()
		}
		r.places.Release(1)
		r.memory.Release(size)
	}, nil
}

// memoryOf estimates what Fit takes at most for an image, beside the file.
func memoryOf(data []byte) int64 {
	config, format, err := configOf(data)
	if err != nil || config.Width*config.Height > mostPixels {
		return 0
	}
	size := decodedSize(data, format, config)
	switch {
	case readsRows(data, format, size):
		size = rowsSize(config)
	case size > mostMemory:
		return 0
	}
	return size + encodedSize(format, config)
}

// encodedSize is what the result takes while it is written. A JPEG hardly ever
// becomes a WebP, which costs far more than all the rest of a usual image.
func encodedSize(format string, config image.Config) int64 {
	out := scaled(image.Pt(config.Width, config.Height), modelruntime.MaxImageEdge)
	pixels := int64(out.X) * int64(out.Y)
	if format == "jpeg" {
		return 8 * pixels
	}
	switch config.ColorModel {
	case color.GrayModel, color.Gray16Model, color.RGBAModel, color.RGBA64Model, color.YCbCrModel:
		return 70 * pixels
	}
	return 140 * pixels // the alpha channel is an image of its own
}

// readsRows tells whether an image is read row by row.
func readsRows(data []byte, format string, size int64) bool {
	return format == "png" && size > rowsFrom && len(data) > 28 && data[28] == 0
}

// rowsSize is for the rows that resample keeps.
func rowsSize(config image.Config) int64 {
	return int64(config.Width) * 8 * int64(min(2*config.Height+8, 48))
}

// decodedSize is what the decoder of a format takes for a whole image.
func decodedSize(data []byte, format string, config image.Config) int64 {
	pixels := int64(config.Width) * int64(config.Height)
	deep := false
	switch config.ColorModel {
	case color.Gray16Model, color.RGBA64Model, color.NRGBA64Model:
		deep = true
	}
	switch format {
	case "jpeg":
		return jpegSize(data, pixels)
	case "webp":
		return webPSize(data, pixels)
	case "avif":
		return 44*pixels + 64<<20 // the memory of the decoder grows in large steps
	case "gif":
		return 5 * pixels // indexes, and colors when a frame does not fill the canvas
	}
	if deep {
		return 8 * pixels
	}
	return 4 * pixels
}

// jpegSize counts the samples of all planes, and for a progressive file also
// the coefficients, which have four bytes each.
func jpegSize(data []byte, pixels int64) int64 {
	size := 3 * pixels
	for marker, body := range jpegSegments(data) {
		if marker < 0xc0 || marker > 0xc2 || len(body) < 6 || len(body) < 6+3*int(body[5]) {
			continue
		}
		var across, down, samples int64
		for i := range int(body[5]) {
			h, v := int64(body[7+3*i]>>4), int64(body[7+3*i]&15)
			across, down, samples = max(across, h), max(down, v), samples+h*v
		}
		if across*down == 0 {
			continue
		}
		size = pixels * samples / (across * down)
		if marker == 0xc2 {
			size *= 5
		}
		if body[5] == 4 {
			size += 4 * pixels // from the planes to CMYK
		}
	}
	return size
}

// webPSize takes 4:2:0 for a lossy image, and four bytes a pixel for a lossless
// one. An alpha channel is a lossless image of its own.
func webPSize(data []byte, pixels int64) int64 {
	size := 2 * pixels
	for name, chunk := range webPChunks(data) {
		if name == "ANMF" && len(chunk) > 20 {
			name = string(chunk[16:20])
		}
		if name == "VP8L" || name == "ALPH" {
			size = max(size, 7*pixels)
		}
	}
	return size
}
