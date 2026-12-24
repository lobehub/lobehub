package picture

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
)

// pngFile is a PNG whose rows are read as they are needed, for images that are
// too large to have them all in memory. The samples are those of image/png.
type pngFile struct {
	width, height, depth int
	color                byte
	palette              [256][4]uint8
	clear                []byte // the tRNS chunk, nil without one
	pixels               []byte // the file from its first IDAT on

	rows      io.Reader
	next      int // the row that is read next
	row, last []byte
}

// The bits of a PNG's color type.
const (
	pngPalette = 1
	pngColor   = 2
	pngAlpha   = 4
)

var errPNG = errors.New("the PNG is broken")

// openPNG reads what comes before the pixels. It is false for an interlaced file,
// which has every row in several places.
func openPNG(data []byte) (*pngFile, bool) {
	const head = 8
	if len(data) < head+25 || !bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) || string(data[12:16]) != "IHDR" || data[28] != 0 {
		return nil, false
	}
	f := &pngFile{
		width: int(binary.BigEndian.Uint32(data[16:])), height: int(binary.BigEndian.Uint32(data[20:])), depth: int(data[24]), color: data[25],
	}
	for i := range f.palette {
		f.palette[i][3] = 255
	}
	for rest := data[head:]; ; {
		name, body, after, ok := pngChunk(rest)
		switch {
		case !ok:
			return nil, false
		case name == "PLTE":
			for i := range min(len(body)/3, 256) {
				copy(f.palette[i][:3], body[3*i:])
			}
		case name == "tRNS":
			f.clear = bytes.Clone(body)
			if f.color == pngPalette|pngColor {
				for i, alpha := range body[:min(len(body), 256)] {
					f.palette[i][3] = alpha
				}
			} else if len(body) < 2 || f.color == pngColor && len(body) < 6 {
				return nil, false
			}
		case name == "IDAT":
			f.pixels = rest
			stride := (f.width*f.samples()*f.depth + 7) / 8
			f.row, f.last = make([]byte, stride+1), make([]byte, stride+1)
			return f, true
		}
		rest = after
	}
}

// pngChunk cuts the first chunk off, when its checksum is right.
func pngChunk(data []byte) (name string, body, after []byte, ok bool) {
	if len(data) < 12 {
		return "", nil, nil, false
	}
	size := int(binary.BigEndian.Uint32(data))
	if size > len(data)-12 || crc32.ChecksumIEEE(data[4:8+size]) != binary.BigEndian.Uint32(data[8+size:]) {
		return "", nil, nil, false
	}
	return string(data[4:8]), data[8 : 8+size], data[12+size:], true
}

// samples is how many numbers the file has for a pixel.
func (f *pngFile) samples() int {
	switch f.color {
	case pngColor:
		return 3
	case pngAlpha:
		return 2
	case pngColor | pngAlpha:
		return 4
	}
	return 1
}

// bands is how many the raster has.
func (f *pngFile) bands() int {
	switch {
	case f.color&pngAlpha != 0 || f.clear != nil:
		return 4
	case f.color == 0:
		return 1
	}
	return 3
}

func (f *pngFile) raster() *loaded {
	if f.depth == 16 {
		return &loaded{wide: raster[uint16]{f.width, f.height, f.bands(), func(y int, out []uint16) {
			f.seek(y)
			spread(f, out, func(i int) uint16 { return binary.BigEndian.Uint16(f.row[1+2*i:]) }, func(i int) uint16 { return binary.BigEndian.Uint16(f.clear[2*i:]) })
		}}}
	}
	return &loaded{narrow: raster[uint8]{f.width, f.height, f.bands(), func(y int, out []uint8) {
		f.seek(y)
		if f.color == pngPalette|pngColor {
			for x := range f.width {
				copy(out[x*len(out)/f.width:][:len(out)/f.width], f.palette[f.bits(x)][:])
			}
			return
		}
		if f.depth < 8 {
			by := uint8(255 / (1<<f.depth - 1))
			spread(f, out, func(i int) uint8 { return f.bits(i) * by }, func(i int) uint8 { return f.clear[2*i+1] * by })
			return
		}
		if len(out) == len(f.row)-1 {
			copy(out, f.row[1:])
			return
		}
		spread(f, out, func(i int) uint8 { return f.row[1+i] }, func(i int) uint8 { return f.clear[2*i+1] })
	}}}
}

// bits is a sample of at most eight bits.
func (f *pngFile) bits(i int) uint8 {
	if f.depth == 8 {
		return f.row[1+i]
	}
	at := i * f.depth
	return f.row[1+at/8] >> (8 - f.depth - at%8) & (1<<f.depth - 1)
}

// spread puts the samples of a row into the bands of the raster. A color that
// the file calls clear gets an alpha of zero.
func spread[T sample](f *pngFile, out []T, value, clear func(i int) T) {
	n, bands := f.samples(), f.bands()
	if bands == 1 {
		for x := range out {
			out[x] = value(x)
		}
		return
	}
	colors := 3
	if f.color&pngColor == 0 {
		colors = 1
	}
	for x := range f.width {
		to := out[x*bands:][:bands]
		for band := range 3 {
			to[band] = value(x*n + min(band, colors-1))
		}
		if bands == 3 {
			continue
		}
		to[3] = ^T(0)
		if f.color&pngAlpha != 0 {
			to[3] = value(x*n + n - 1)
		} else if to[0] == clear(0) && (colors == 1 || to[1] == clear(1) && to[2] == clear(2)) {
			to[3] = 0
		}
	}
}

// seek makes y the current row. Rows are asked for from top to bottom, once for
// every size of the result.
func (f *pngFile) seek(y int) {
	if f.rows == nil || y < f.next-1 {
		stream, err := zlib.NewReader(&pngData{rest: f.pixels})
		if err != nil {
			panic(errPNG)
		}
		f.rows, f.next = stream, 0
		clear(f.row)
	}
	for f.next <= y {
		f.row, f.last = f.last, f.row
		if _, err := io.ReadFull(f.rows, f.row); err != nil {
			panic(errPNG)
		}
		f.unfilter()
		f.next++
	}
}

func (f *pngFile) unfilter() {
	row, above, step := f.row[1:], f.last[1:], max(f.samples()*f.depth/8, 1)
	switch f.row[0] {
	case 0:
	case 1:
		for i := step; i < len(row); i++ {
			row[i] += row[i-step]
		}
	case 2:
		for i, v := range above[:len(row)] {
			row[i] += v
		}
	case 3:
		for i := range row {
			left := 0
			if i >= step {
				left = int(row[i-step])
			}
			row[i] += uint8((left + int(above[i])) / 2)
		}
	case 4:
		for i := range row {
			left, corner := 0, 0
			if i >= step {
				left, corner = int(row[i-step]), int(above[i-step])
			}
			up := int(above[i])
			a, b, c := up-corner, left-corner, left+up-2*corner
			a, b, c = max(a, -a), max(b, -b), max(c, -c)
			switch {
			case a <= b && a <= c:
				row[i] += uint8(left)
			case b <= c:
				row[i] += uint8(up)
			default:
				row[i] += uint8(corner)
			}
		}
	default:
		panic(errPNG)
	}
}

// pngData gives the content of the IDAT chunks as one stream.
type pngData struct{ rest, body []byte }

func (d *pngData) Read(p []byte) (int, error) {
	for len(d.body) == 0 {
		name, body, after, ok := pngChunk(d.rest)
		if !ok || name != "IDAT" {
			return 0, io.ErrUnexpectedEOF
		}
		d.body, d.rest = body, after
	}
	n := copy(p, d.body)
	d.body = d.body[n:]
	return n, nil
}
