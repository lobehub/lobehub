package picture

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"slices"

	"github.com/gen2brain/avif"
)

var errAVIF = errors.New("sharp does not read this kind of AVIF")

// decodeAVIF turns the image as the file says. Like the libraries in sharp it
// takes neither an animation nor samples of more than 8 bits.
func decodeAVIF(data []byte) (image.Image, error) {
	if bytes.Equal(data[8:12], []byte("avis")) {
		return nil, errAVIF
	}
	// With any other brand the library would take the frames of a file that also
	// has a still image, and make room for all of them.
	data = slices.Concat(data[:8], []byte("avif"), data[12:])
	// The library gives a blank image, and no error, for data that it could not
	// decode. Then the time of the picture is not set either. A still one has 1.
	all, err := avif.DecodeAll(bytes.NewReader(data), avif.Options{AutoRotate: true})
	if err != nil {
		return nil, err
	}
	source, ok := all.Image[0].(*image.RGBA)
	if !ok {
		return nil, errAVIF
	}
	if all.Delay[0] != 1 || !avifHasAlpha(data) && !source.Opaque() {
		return nil, avif.ErrDecode
	}
	// The copy lets go of the memory of the decoder, which is ten times as much.
	out := &image.NRGBA{Pix: bytes.Clone(source.Pix), Stride: source.Stride, Rect: source.Rect}
	for i := 0; i+4 <= len(out.Pix); i += 4 {
		pixel := out.Pix[i:][:4]
		if a := int(pixel[3]); a != 0 && a != 255 {
			for k, v := range pixel[:3] {
				pixel[k] = uint8(min((int(v)*255+a/2)/a, 255))
			}
		}
	}
	return out, nil
}

// avifProperties walks what an AVIF says about its images: the turn, the color
// profile, and whether one of them is the alpha channel of another.
func avifProperties(data []byte) func(yield func(string, []byte) bool) {
	return func(yield func(string, []byte) bool) {
		if !isAVIF(data) {
			return
		}
		meta := box(data, "meta")
		for name, body := range boxes(box(box(meta[min(len(meta), 4):], "iprp"), "ipco")) {
			if !yield(name, body) {
				return
			}
		}
	}
}

func isAVIF(data []byte) bool {
	return len(data) >= 12 && string(data[4:8]) == "ftyp" && !bytes.Equal(data[8:12], []byte("avis"))
}

func avifHasAlpha(data []byte) bool {
	for name, body := range avifProperties(data) {
		if name == "auxC" && bytes.Contains(body, []byte("alpha")) {
			return true
		}
	}
	return false
}

// avifLies tells whether the image is turned by a quarter.
func avifLies(data []byte) bool {
	for name, body := range avifProperties(data) {
		if name == "irot" && len(body) > 0 {
			return body[0]&1 == 1
		}
	}
	return false
}

func avifProfile(data []byte) []byte {
	for name, body := range avifProperties(data) {
		if name == "colr" && len(body) > 4 && (string(body[:4]) == "prof" || string(body[:4]) == "rICC") {
			return body[4:]
		}
	}
	return nil
}

// box finds the first box of a name, nil without one.
func box(data []byte, name string) []byte {
	for found, body := range boxes(data) {
		if found == name {
			return body
		}
	}
	return nil
}

// boxes walks the parts of a file in the format of ISO/IEC 14496-12.
func boxes(data []byte) func(yield func(string, []byte) bool) {
	return func(yield func(string, []byte) bool) {
		for len(data) >= 8 {
			head, size := 8, uint64(binary.BigEndian.Uint32(data))
			switch {
			case size == 0:
				size = uint64(len(data))
			case size == 1 && len(data) >= 16:
				head, size = 16, binary.BigEndian.Uint64(data[8:])
			}
			if size < uint64(head) || size > uint64(len(data)) || !yield(string(data[4:8]), data[head:size]) {
				return
			}
			data = data[size:]
		}
	}
}
