package picture

import (
	"bytes"
	"compress/flate"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"fmt"
	"hash"
	"hash/adler32"
	"hash/crc32"
	"image"
	"image/color"
	"io"
	"math"
)

// image/png refuses many files that sharp reads, and users do have them: files
// that lack their end, or have more pixels than they say. This reader accepts
// and ignores what libspng does. Nothing after the last row counts, not even a
// checksum. Before the pixels a chunk that is broken only counts when the image
// needs it.

// pngFile is what a PNG has before its pixels. Its rows are read as they are
// needed, because an image can be too large to have it all in memory.
type pngFile struct {
	width, height, depth int
	color                byte
	interlaced           bool
	palette              [256][4]uint8
	clear                []byte // the tRNS chunk, nil without one
	icc                  []byte // the iCCP chunk
	exif                 []byte
	density              []byte // the pHYs chunk
	pixels               []byte // the file from its first IDAT on

	data      *pngData
	rows      io.Reader // data without its compression
	sum       hash.Hash32
	size      int64 // of the rows that were read
	next      int   // the row that is read next
	across    int   // the pixels of a row, fewer than width in most passes
	row, last []byte
}

// loadPNG reads the pixels, or gets ready to read the rows of a large image.
func loadPNG(data []byte) (*loaded, error) {
	f, err := openPNG(data)
	if err != nil {
		return nil, err
	}
	if f.width*f.height > mostPixels {
		return nil, errPixels
	}
	var out *loaded
	switch size := decodedSize(data, "png", f.config()); {
	case readsRows(data, "png", size):
		out = f.raster()
	case size > mostMemory:
		return nil, errMemory
	default:
		out = f.whole()
	}
	out.size, out.format, out.colors = image.Pt(f.width, f.height), "png", newConversion(f.profile())
	return out, nil
}

// The bits of a PNG's color type.
const (
	pngPalette = 1
	pngColor   = 2
	pngAlpha   = 4
)

const pngSignature = "\x89PNG\r\n\x1a\n"

func isPNG(data []byte) bool { return bytes.HasPrefix(data, []byte(pngSignature)) }

func brokenPNG(what string, args ...any) error {
	return fmt.Errorf("the PNG is broken: "+what, args...)
}

var errRows = errors.New("the PNG is broken: too few pixels")

// pngChunk is one chunk of a file.
type pngChunk struct {
	name             string
	body, sum, after []byte
	summed           []byte // what the checksum is of
}

func (c pngChunk) checked() bool {
	return c.sum != nil && crc32.ChecksumIEEE(c.summed) == binary.BigEndian.Uint32(c.sum)
}

// cutChunk takes the first chunk off. The checksum may be missing.
func cutChunk(data []byte) (pngChunk, error) {
	if len(data) < 8 {
		return pngChunk{}, brokenPNG("it ends too early")
	}
	name, size := string(data[4:8]), binary.BigEndian.Uint32(data)
	if size > math.MaxInt32 || int(size) > len(data)-8 {
		return pngChunk{}, brokenPNG("%q has %d bytes and %d are there", name, size, len(data)-8)
	}
	end := 8 + int(size)
	c := pngChunk{name: name, body: data[8:end], summed: data[4:end]}
	if len(data) >= end+4 {
		c.sum, c.after = data[end:end+4], data[end+4:]
	}
	return c, nil
}

// openPNG reads what comes before the pixels.
func openPNG(data []byte) (*pngFile, error) {
	if !isPNG(data) {
		return nil, brokenPNG("it does not start like one")
	}
	c, err := cutChunk(data[len(pngSignature):])
	switch {
	case err != nil:
		return nil, err
	case c.name != "IHDR" || len(c.body) != 13:
		return nil, brokenPNG("it starts with %d bytes of %q", len(c.body), c.name)
	case !c.checked():
		return nil, brokenPNG("the checksum of %q is wrong", c.name)
	}
	f := &pngFile{
		width: int(binary.BigEndian.Uint32(c.body)), height: int(binary.BigEndian.Uint32(c.body[4:])),
		depth: int(c.body[8]), color: c.body[9], interlaced: c.body[12] == 1,
	}
	if f.width == 0 || f.height == 0 || max(f.width, f.height) > math.MaxInt32 || c.body[10] != 0 || c.body[11] != 0 || c.body[12] > 1 || !f.known() {
		return nil, brokenPNG("the header says % x", c.body)
	}
	for i := range f.palette {
		f.palette[i][3] = 255
	}
	seen := map[string]bool{}
	colors := 0
	for {
		rest := c.after
		if c, err = cutChunk(rest); err != nil {
			return nil, err
		}
		if c.name == "IDAT" {
			if f.color == pngPalette|pngColor && colors == 0 {
				return nil, brokenPNG("there is no palette")
			}
			f.pixels = rest
			return f, nil
		}
		if c.name[0]&0x20 != 0 {
			f.extra(c, seen, colors)
			continue
		}
		switch n := len(c.body) / 3; {
		case !c.checked():
			return nil, brokenPNG("the checksum of %q is wrong", c.name)
		case c.name != "PLTE":
			return nil, brokenPNG("there is a chunk %q before the pixels", c.name)
		case seen["tRNS"] || seen["bKGD"] || seen["hIST"]:
			return nil, brokenPNG("the palette comes too late")
		case len(c.body)%3 != 0 || n == 0 || n > 256 || f.color == pngPalette|pngColor && n > 1<<f.depth:
			return nil, brokenPNG("the palette has %d bytes", len(c.body))
		default:
			colors = n
			for i := range n {
				copy(f.palette[i][:3], c.body[3*i:])
			}
		}
	}
}

// known tells whether the type and the depth go together.
func (f *pngFile) known() bool {
	switch f.color {
	case 0:
		return f.depth == 1 || f.depth == 2 || f.depth == 4 || f.depth == 8 || f.depth == 16
	case pngPalette | pngColor:
		return f.depth == 1 || f.depth == 2 || f.depth == 4 || f.depth == 8
	case pngColor, pngAlpha, pngColor | pngAlpha:
		return f.depth == 8 || f.depth == 16
	}
	return false
}

// extra takes a chunk that an image can do without. Only the first of a kind
// counts. With a wrong checksum it says nothing, but is still the first.
func (f *pngFile) extra(c pngChunk, seen map[string]bool, colors int) {
	size, paletted := len(c.body), f.color == pngPalette|pngColor
	fits := false
	switch c.name {
	case "tRNS":
		switch f.color {
		case 0:
			fits = size == 2
		case pngColor:
			fits = size == 6
		case pngPalette | pngColor:
			fits = size > 0 && size <= colors
		}
	case "bKGD":
		switch {
		case paletted:
			fits = size == 1 && int(c.body[0]) < colors
		case f.color&pngColor != 0:
			fits = size == 6
		default:
			fits = size == 2
		}
	case "hIST":
		fits = colors > 0 && size == 2*colors
	case "pHYs":
		fits = size == 9 && max(binary.BigEndian.Uint32(c.body), binary.BigEndian.Uint32(c.body[4:])) <= math.MaxInt32 && c.body[8] < 2
	case "eXIf":
		fits = size > 0
	case "iCCP":
		fits = size > 0 && colors == 0
	}
	if !fits || seen[c.name] {
		return
	}
	seen[c.name] = true
	if !c.checked() {
		return
	}
	switch c.name {
	case "tRNS":
		f.clear = bytes.Clone(c.body)
		if paletted {
			for i, alpha := range c.body {
				f.palette[i][3] = alpha
			}
		} else if f.depth < 16 {
			for i := 0; i < size; i += 2 {
				f.clear[i], f.clear[i+1] = 0, f.clear[i+1]&(1<<f.depth-1)
			}
		}
	case "pHYs":
		f.density = c.body
	case "eXIf":
		f.exif = c.body
	case "iCCP":
		f.icc = c.body
	}
}

// profile unpacks the iCCP chunk. libspng is strict with the name before it.
func (f *pngFile) profile() []byte {
	name, packed, found := bytes.Cut(f.icc, []byte{0})
	if !found || len(name) == 0 || len(name) > 79 || len(packed) == 0 || packed[0] != 0 {
		return nil
	}
	for i, c := range name {
		if c < 32 || c > 126 && c < 161 || c == 32 && (i == 0 || i == len(name)-1 || name[i-1] == 32) {
			return nil
		}
	}
	reader, err := zlib.NewReader(bytes.NewReader(packed[1:]))
	if err != nil {
		return nil
	}
	profile, err := io.ReadAll(io.LimitReader(reader, mostProfile))
	if err != nil {
		return nil
	}
	return profile
}

// config is what image.DecodeConfig says of other files.
func (f *pngFile) config() image.Config {
	model := color.NRGBAModel
	switch bands := f.bands(); {
	case f.depth == 16 && bands == 4:
		model = color.NRGBA64Model
	case f.depth == 16 && bands == 3:
		model = color.RGBA64Model
	case f.depth == 16:
		model = color.Gray16Model
	case bands == 3:
		model = color.RGBAModel
	case bands == 1:
		model = color.GrayModel
	}
	return image.Config{ColorModel: model, Width: f.width, Height: f.height}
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

// raster reads the rows from top to bottom, once for every size of the result.
func (f *pngFile) raster() *loaded {
	if f.depth == 16 {
		return &loaded{wide: raster[uint16]{f.width, f.height, f.bands(), func(y int, out []uint16) {
			f.seek(y)
			f.wideRow(out)
		}}}
	}
	return &loaded{narrow: raster[uint8]{f.width, f.height, f.bands(), func(y int, out []uint8) {
		f.seek(y)
		f.narrowRow(out)
	}}}
}

// whole has all rows in memory.
func (f *pngFile) whole() *loaded {
	if f.depth == 16 {
		return &loaded{wide: wholeRaster(f, f.wideRow)}
	}
	return &loaded{narrow: wholeRaster(f, f.narrowRow)}
}

func wholeRaster[T sample](f *pngFile, read func(out []T)) raster[T] {
	bands := f.bands()
	stride := f.width * bands
	all := make([]T, stride*f.height)
	if !f.interlaced {
		for y := range f.height {
			f.seek(y)
			read(all[y*stride:][:stride])
		}
	} else {
		f.begin(f.width)
		row := make([]T, stride)
		for _, pass := range passes {
			across := (f.width - pass.x + pass.right - 1) / pass.right
			if across <= 0 || pass.y >= f.height {
				continue
			}
			f.narrow(across)
			for y := pass.y; y < f.height; y += pass.down {
				f.advance()
				read(row[:across*bands])
				to := all[y*stride:][:stride]
				for x := range across {
					copy(to[(pass.x+x*pass.right)*bands:][:bands], row[x*bands:])
				}
			}
		}
		f.end()
	}
	f.data, f.rows, f.row, f.last = nil, nil, nil, nil
	return raster[T]{f.width, f.height, bands, func(y int, out []T) { copy(out, all[y*stride:][:stride]) }}
}

// passes are the seven parts of an interlaced file: where they start, and how
// far apart their pixels are.
var passes = [7]struct{ x, y, right, down int }{{0, 0, 8, 8}, {4, 0, 8, 8}, {0, 4, 4, 8}, {2, 0, 4, 4}, {0, 2, 2, 4}, {1, 0, 2, 2}, {0, 1, 1, 2}}

func (f *pngFile) wideRow(out []uint16) {
	spread(f, out, func(i int) uint16 { return binary.BigEndian.Uint16(f.row[1+2*i:]) }, func(i int) uint16 { return binary.BigEndian.Uint16(f.clear[2*i:]) })
}

func (f *pngFile) narrowRow(out []uint8) {
	switch {
	case f.color == pngPalette|pngColor:
		bands := f.bands()
		for x := range f.across {
			copy(out[x*bands:][:bands], f.palette[f.bits(x)][:])
		}
	case f.depth < 8:
		by := uint8(255 / (1<<f.depth - 1))
		spread(f, out, func(i int) uint8 { return f.bits(i) * by }, func(i int) uint8 { return f.clear[2*i+1] * by })
	case len(out) == len(f.row)-1:
		copy(out, f.row[1:])
	default:
		spread(f, out, func(i int) uint8 { return f.row[1+i] }, func(i int) uint8 { return f.clear[2*i+1] })
	}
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
	for x := range f.across {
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

// seek makes y the current row of a file that is not interlaced.
func (f *pngFile) seek(y int) {
	if f.rows == nil || y < f.next-1 {
		f.begin(f.width)
	}
	for f.next <= y {
		f.advance()
		if f.next++; f.next == f.height {
			f.end()
		}
	}
}

// begin goes to the start of the pixels.
func (f *pngFile) begin(across int) {
	f.data = &pngData{rest: f.pixels}
	var head [2]byte
	for i := range head {
		b, err := f.data.ReadByte()
		if err != nil {
			panic(err)
		}
		head[i] = b
	}
	// The method, the size of the window, the check, and no dictionary.
	if head[0]&15 != 8 || head[0]>>4 > 7 || binary.BigEndian.Uint16(head[:])%31 != 0 || head[1]&0x20 != 0 {
		panic(brokenPNG("its pixels start with % x", head))
	}
	f.rows, f.sum, f.next = flate.NewReader(f.data), adler32.New(), 0
	f.size = 0
	f.narrow(across)
}

// narrow makes the rows that follow this wide. The one above the first is empty.
func (f *pngFile) narrow(across int) {
	size := 1 + (across*f.samples()*f.depth+7)/8
	if size > cap(f.row) {
		f.row, f.last = make([]byte, size), make([]byte, size)
	}
	f.across, f.row, f.last = across, f.row[:size], f.last[:size]
	clear(f.row)
}

// advance reads the next row. flate gives everything before an error first.
func (f *pngFile) advance() {
	f.row, f.last = f.last, f.row
	if _, err := io.ReadFull(f.rows, f.row); err != nil {
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			err = errRows
		}
		panic(err)
	}
	_, _ = f.sum.Write(f.row)
	f.size += int64(len(f.row))
	f.unfilter()
}

// end looks at what follows the last row. zlib goes on until it has another
// byte of pixels or needs the next chunk, so what is wrong up to there counts,
// and so does the checksum when all of it is there.
func (f *pngFile) end() {
	_, err := io.ReadFull(f.rows, make([]byte, 1))
	broken, rest := errors.As(err, new(flate.CorruptInputError)), f.data.now.body
	if err == io.EOF && len(rest) >= 4 {
		broken = binary.BigEndian.Uint32(rest) != f.sum.Sum32()
	}
	if !broken {
		return
	}
	// flate reads ahead. What is wrong does not count when the chunks before
	// this one have all rows.
	if f.data.chunks > 1 {
		before := &pngData{rest: f.pixels, most: f.data.chunks - 1}
		_, first := io.CopyN(io.Discard, before, 2)
		if _, err := io.CopyN(io.Discard, flate.NewReader(before), f.size); first == nil && err == nil {
			return
		}
	}
	panic(brokenPNG("what follows its pixels is wrong"))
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
		panic(brokenPNG("a row has the filter %d", f.row[0]))
	}
}

// pngData gives the content of the IDAT chunks as one stream. The checksum of a
// chunk only matters when the next one is needed.
type pngData struct {
	rest   []byte
	now    pngChunk
	chunks int // that were read
	most   int // of them, 0 for all
}

func (d *pngData) fill() error {
	for len(d.now.body) == 0 {
		if d.now.name != "" {
			if d.now.sum != nil && !d.now.checked() {
				return brokenPNG("the checksum of %q is wrong", d.now.name)
			}
			d.rest = d.now.after
		}
		if d.chunks++; d.most > 0 && d.chunks > d.most {
			return io.ErrUnexpectedEOF
		}
		c, err := cutChunk(d.rest)
		if err != nil {
			return err
		}
		if c.name != "IDAT" {
			return brokenPNG("%q comes before the last of the pixels", c.name)
		}
		d.now = c
	}
	return nil
}

func (d *pngData) Read(p []byte) (int, error) {
	if err := d.fill(); err != nil {
		return 0, err
	}
	n := copy(p, d.now.body)
	d.now.body = d.now.body[n:]
	return n, nil
}

// ReadByte keeps flate from putting a buffer in between.
func (d *pngData) ReadByte() (byte, error) {
	if err := d.fill(); err != nil {
		return 0, err
	}
	b := d.now.body[0]
	d.now.body = d.now.body[1:]
	return b, nil
}
