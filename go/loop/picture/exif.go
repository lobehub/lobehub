package picture

import (
	"bytes"
	"encoding/binary"
	"math"
)

// exif is a block of EXIF data, or a whole TIFF, which has the same form.
type exif struct {
	data  []byte
	order binary.ByteOrder
}

// exifOf finds the block of a file.
func exifOf(data []byte) exif {
	block := exifBlock(data)
	if bytes.HasPrefix(block, []byte("MM")) {
		return exif{block, binary.BigEndian}
	}
	return exif{block, binary.LittleEndian}
}

func exifBlock(data []byte) []byte {
	switch {
	case isTIFF(data):
		return data
	case bytes.HasPrefix(data, []byte("\xff\xd8")):
		for marker, segment := range jpegSegments(data) {
			if block, found := bytes.CutPrefix(segment, []byte("Exif\x00\x00")); found && marker == 0xe1 {
				return block
			}
		}
	default:
		for name, chunk := range pngChunks(data) {
			if name == "eXIf" {
				return chunk
			}
		}
		for name, chunk := range webPChunks(data) {
			if name == "EXIF" {
				return bytes.TrimPrefix(chunk, []byte("Exif\x00\x00"))
			}
		}
	}
	return nil
}

func isTIFF(data []byte) bool {
	return bytes.HasPrefix(data, []byte("II*\x00")) || bytes.HasPrefix(data, []byte("MM\x00*"))
}

// value gives the four bytes that a tag of the first directory holds.
func (e exif) value(tag uint16) ([]byte, bool) {
	if len(e.data) < 8 {
		return nil, false
	}
	at := int(e.order.Uint32(e.data[4:]))
	if at < 8 || at+2 > len(e.data) {
		return nil, false
	}
	entries := e.data[at+2:]
	for range e.order.Uint16(e.data[at:]) {
		if len(entries) < 12 {
			break
		}
		if e.order.Uint16(entries) == tag {
			return entries[8:12], true
		}
		entries = entries[12:]
	}
	return nil, false
}

func (e exif) short(tag uint16, missing int) int {
	if value, ok := e.value(tag); ok {
		return int(e.order.Uint16(value))
	}
	return missing
}

// ratio is 0 when it divides by zero.
func (e exif) ratio(tag uint16) (float64, bool) {
	value, ok := e.value(tag)
	if !ok {
		return 0, false
	}
	at := int(e.order.Uint32(value))
	if at+8 > len(e.data) {
		return 0, false
	}
	over, under := e.order.Uint32(e.data[at:]), e.order.Uint32(e.data[at+4:])
	if under == 0 {
		return 0, true
	}
	return float64(over) / float64(under), true
}

// resolution is in pixels per millimeter. Both directions have to be there, but
// only the first one counts.
func (e exif) resolution() (float64, bool) {
	across, ok := e.ratio(0x011a)
	if _, down := e.ratio(0x011b); !ok || !down {
		return 0, false
	}
	switch e.short(0x0128, 2) {
	case 1:
		return across, true
	case 2:
		return across / 25.4, true
	case 3:
		return across / 10, true
	}
	return 0, false
}

// orientation reads how a picture has to be turned, 1 when nothing says so.
func orientation(data []byte) int { return exifOf(data).short(0x0112, 1) }

// screen is what libvips takes a PNG or a JPEG for that does not state a
// density: 72 pixels per inch.
const screen = 72 / 25.4

// density is what sharp writes into the pHYs chunk of a PNG, in both directions.
// Each decoder of libvips has its own idea of an image that states none.
func density(data []byte) uint32 {
	perMillimeter := 1.0
	switch {
	case isTIFF(data):
		if stated, ok := exifOf(data).resolution(); ok {
			perMillimeter = stated
		}
	case bytes.HasPrefix(data, []byte("\xff\xd8")):
		perMillimeter = jpegDensity(data)
	case bytes.HasPrefix(data, []byte("\x89PNG")):
		perMillimeter = pngDensity(data)
	}
	return uint32(uint64(math.RoundToEven(perMillimeter * 1000)))
}

func pngDensity(data []byte) float64 {
	if stated, ok := exifOf(data).resolution(); ok {
		return stated
	}
	for name, chunk := range pngChunks(data) {
		if name != "pHYs" || len(chunk) != 9 {
			continue
		}
		across, down := binary.BigEndian.Uint32(chunk), binary.BigEndian.Uint32(chunk[4:])
		switch {
		case max(across, down) > math.MaxInt32: // libspng refuses it
		case chunk[8] == 0:
			return float64(across)
		case chunk[8] == 1:
			return float64(across) / 1000
		}
		break
	}
	return screen
}

func jpegDensity(data []byte) float64 {
	if stated, ok := exifOf(data).resolution(); ok {
		return stated
	}
	for marker, segment := range jpegSegments(data) {
		if marker != 0xe0 || len(segment) < 12 || !bytes.HasPrefix(segment, []byte("JFIF\x00")) {
			continue
		}
		across, down := binary.BigEndian.Uint16(segment[8:]), binary.BigEndian.Uint16(segment[10:])
		switch {
		case across == 1 || down == 1: // the shape of a pixel
		case segment[7] == 1:
			return float64(across) / 25.4
		case segment[7] == 2:
			return float64(across) / 10
		}
		break
	}
	return screen
}
