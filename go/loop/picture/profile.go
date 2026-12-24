package picture

// The conversion is a translation of parts of Little CMS 2.17 (cmsopt.c,
// cmsgamma.c, cmsintrp.c, cmsmtrx.c, cmstypes.c and lcms2_internal.h). Finding a
// profile and its tags is new.
//
//	Copyright (c) 1998-2024 Marti Maria Saguer
//
//	Permission is hereby granted, free of charge, to any person obtaining
//	a copy of this software and associated documentation files (the "Software"),
//	to deal in the Software without restriction, including without limitation
//	the rights to use, copy, modify, merge, publish, distribute, sublicense,
//	and/or sell copies of the Software, and to permit persons to whom the Software
//	is furnished to do so, subject to the following conditions:
//
//	The above copyright notice and this permission notice shall be included in
//	all copies or substantial portions of the Software.
//
//	THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
//	EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
//	THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
//	NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
//	LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
//	OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
//	WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"io"
	"math"
)

// The colors of screenshots and photos are often those of a display. sharp
// makes sRGB of them with Little CMS, and this repeats its fixed point numbers
// for profiles of three curves and a matrix. Profiles with tables, those of
// gray images, of images with 16 bits and of TIFF files are ignored.

// conversion turns the colors of a profile into sRGB. Without a matrix only
// the curves count.
type conversion struct {
	before [3][256]int32 // with 14 bits after the point
	matrix [3][3]int32
	after  *[1<<14 + 1]uint8
	curves *[3][256]uint8
}

func (c *conversion) row(row []uint8, bands int) {
	if c.curves != nil {
		for ; len(row) >= bands; row = row[bands:] {
			row[0], row[1], row[2] = c.curves[0][row[0]], c.curves[1][row[1]], c.curves[2][row[2]]
		}
		return
	}
	m := &c.matrix
	for ; len(row) >= bands; row = row[bands:] {
		r, g, b := c.before[0][row[0]], c.before[1][row[1]], c.before[2][row[2]]
		row[0] = c.after[min(max((m[0][0]*r+m[0][1]*g+m[0][2]*b+1<<13)>>14, 0), 1<<14)]
		row[1] = c.after[min(max((m[1][0]*r+m[1][1]*g+m[1][2]*b+1<<13)>>14, 0), 1<<14)]
		row[2] = c.after[min(max((m[2][0]*r+m[2][1]*g+m[2][2]*b+1<<13)>>14, 0), 1<<14)]
	}
}

// on applies the conversion to an image with colors.
func (c *conversion) on(source raster[uint8]) raster[uint8] {
	if c == nil || source.bands < 3 {
		return source
	}
	row, bands := source.row, source.bands
	source.row = func(y int, out []uint8) {
		row(y, out)
		c.row(out, bands)
	}
	return source
}

// The numbers of the sRGB profile that libvips brings, in 1/65536: a color a
// column, and its curve. The profile is marked as CC0.
var (
	sRGBColors = [3][3]float64{{28576, 25238, 9376}, {14578, 46985, 3973}, {911, 6362, 46788}}
	sRGBCurve  = []float64{157289, 62119, 3417, 5072, 2651}
)

func newConversion(profile []byte) *conversion {
	tags := profileTags(profile)
	if tags == nil {
		return nil
	}
	var colors [3][3]float64
	var curves [3]func(float32) float32
	for i, name := range []string{"r", "g", "b"} {
		tag := tags[name+"XYZ"]
		if len(tag) < 20 || string(tag[:4]) != "XYZ " {
			return nil
		}
		for k := range colors {
			colors[k][i] = fixed(tag[8+4*k:])
		}
		if curves[i] = curveOf(tags[name+"TRC"]); curves[i] == nil {
			return nil
		}
	}
	c, same := &conversion{}, true
	for i, row := range inverse(sRGBColors) {
		for k := range 3 {
			value := 65536 * (float64(row[0]*colors[0][k]) + float64(row[1]*colors[1][k]) + float64(row[2]*colors[2][k]))
			if math.IsNaN(value) || math.Abs(value) > 1<<16 {
				return nil
			}
			c.matrix[i][k] = int32(math.Floor(value*(1<<14) + 0.5))
			unit := 0.0
			if i == k {
				unit = 1
			}
			same = same && math.Abs(value-unit) < 1.0/65535
		}
	}
	if same {
		return joined(curves)
	}
	for i, curve := range curves {
		for k := range c.before[i] {
			value := float64(curve(float32(float64(k) / 255)))
			if !(math.Abs(value) <= 2) {
				return nil // The products would not fit.
			}
			c.before[i][k] = int32(math.Floor(value*(1<<14) + 0.5))
		}
	}
	c.after = new([1<<14 + 1]uint8)
	for i := range c.after {
		c.after[i] = nearest(word(encodedSRGB(float32(i) / (1 << 14))))
	}
	return c
}

// joined makes one curve of two for colors that are those of sRGB. It is nil
// when nothing would change.
func joined(curves [3]func(float32) float32) *conversion {
	c, linear := &conversion{curves: new([3][256]uint8)}, true
	for i, curve := range curves {
		table := make([]uint16, 4096)
		for k := range table {
			table[k] = word(encodedSRGB(curve(float32(float64(k) / 4095))))
			straight := int(math.Floor(float64(k)*65535/4095 + 0.5))
			linear = linear && max(int(table[k])-straight, straight-int(table[k])) <= 15
		}
		for k := range c.curves[i] {
			c.curves[i][k] = nearest(between(table, uint16(k*257)))
		}
	}
	if linear {
		return nil
	}
	return c
}

func inverse(m [3][3]float64) (out [3][3]float64) {
	determinant := 0.0
	for i := range 3 {
		for k := range 3 {
			a, b, c, d := (i+1)%3, (i+2)%3, (k+1)%3, (k+2)%3
			out[k][i] = float64(m[a][c]*m[b][d]) - float64(m[a][d]*m[b][c])
		}
		determinant += float64(m[0][i] * out[i][0])
	}
	for i := range 3 {
		for k := range 3 {
			out[i][k] /= determinant
		}
	}
	return out
}

// word gives a value from 0 to 1 as 16 bits.
func word(value float32) uint16 {
	v := float64(value)*65535 + 0.5
	if !(v > 0) {
		return 0
	}
	return uint16(min(v, 65535))
}

// nearest makes a byte of 16 bits.
func nearest(v uint16) uint8 { return uint8((uint32(v)*65281 + 1<<23) >> 24) }

// encodedSRGB undoes the curve of sRGB.
func encodedSRGB(value float32) float32 {
	g, a, b, c, d := sRGBCurve[0]/65536, sRGBCurve[1]/65536, sRGBCurve[2]/65536, sRGBCurve[3]/65536, sRGBCurve[4]/65536
	if v := float64(value); v >= math.Pow(float64(a*d)+b, g) {
		return float32((math.Pow(v, 1/g) - b) / a)
	}
	return float32(float64(value) / c)
}

func fixed(data []byte) float64 {
	return float64(int32(binary.BigEndian.Uint32(data))) / 65536
}

// curveOf reads a table or a formula that makes light of samples.
func curveOf(tag []byte) func(float32) float32 {
	if len(tag) < 12 {
		return nil
	}
	power := func(gamma float64) func(float32) float32 {
		return func(v float32) float32 { return float32(math.Pow(float64(v), gamma)) }
	}
	switch string(tag[:4]) {
	case "curv":
		count, rest := binary.BigEndian.Uint32(tag[8:]), tag[12:]
		if count > 0x7fff || int(count) > len(rest)/2 {
			return nil
		}
		switch count {
		case 0:
			return power(1)
		case 1:
			return power(float64(binary.BigEndian.Uint16(rest)) / 256)
		}
		table := make([]uint16, count)
		for i := range table {
			table[i] = binary.BigEndian.Uint16(rest[2*i:])
		}
		return func(v float32) float32 { return float32(float64(between(table, word(v))) / 65535) }
	case "para":
		kind, rest := int(binary.BigEndian.Uint16(tag[8:])), tag[12:]
		if kind > 4 || len(rest) < 4*[]int{1, 3, 4, 5, 7}[kind] {
			return nil
		}
		p := make([]float64, 7)
		for i := range []int{1, 3, 4, 5, 7}[kind] {
			p[i] = fixed(rest[4*i:])
		}
		return formula(kind, p)
	}
	return nil
}

// formula is a curve of the ICC specification: a power from some point on, and
// a line before it.
func formula(kind int, p []float64) func(float32) float32 {
	gamma, a, b, line, from, add, start := p[0], p[1], p[2], p[3], p[4], p[5], p[6]
	switch kind {
	case 0:
		return func(v float32) float32 { return float32(math.Pow(float64(v), gamma)) }
	case 1, 2:
		if a == 0 {
			return nil
		}
		from, line, add, start = -b/a, 0, p[3], p[3]
		if kind == 2 {
			from = max(from, 0)
		}
	}
	return func(v float32) float32 {
		x := float64(v)
		if x < from {
			return float32(float64(x*line) + start)
		}
		if x = float64(a*x) + b; x <= 0 {
			return float32(add)
		}
		return float32(math.Pow(x, gamma) + add)
	}
}

// between reads a table with straight lines between its values.
func between(table []uint16, at uint16) uint16 {
	if at == 0xffff {
		return table[len(table)-1]
	}
	place := (len(table) - 1) * int(at)
	place += (place + 0x7fff) / 0xffff
	low, high := int(table[place>>16]), int(table[place>>16+1])
	return uint16(low + ((high-low)*(place&0xffff)+0x8000)>>16)
}

// profileTags gives the tags of a profile that has colors and no tables.
func profileTags(profile []byte) map[string][]byte {
	if len(profile) < 132 || string(profile[16:24]) != "RGB XYZ " || string(profile[36:40]) != "acsp" {
		return nil
	}
	tags := map[string][]byte{}
	entries := profile[132:]
	for range min(binary.BigEndian.Uint32(profile[128:]), 100) {
		if len(entries) < 12 {
			return nil
		}
		at, size := uint64(binary.BigEndian.Uint32(entries[4:])), uint64(binary.BigEndian.Uint32(entries[8:]))
		if at+size <= uint64(len(profile)) {
			tags[string(entries[:4])] = profile[at : at+size]
		}
		entries = entries[12:]
	}
	if tags["A2B0"] != nil || tags["D2B0"] != nil {
		return nil
	}
	return tags
}

const mostProfile = 4 << 20

// profileOf finds the color profile of a file.
func profileOf(data []byte) []byte {
	if bytes.HasPrefix(data, []byte("\xff\xd8")) {
		return jpegProfile(data)
	}
	for name, chunk := range pngChunks(data) {
		if name == "IDAT" {
			return nil
		}
		if _, packed, found := bytes.Cut(chunk, []byte{0}); name == "iCCP" && found && len(packed) > 0 {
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
	}
	for name, chunk := range webPChunks(data) {
		if name == "ICCP" {
			return chunk
		}
	}
	return avifProfile(data)
}

// jpegProfile puts the parts of a profile together.
func jpegProfile(data []byte) []byte {
	parts, count := map[byte][]byte{}, 0
	for marker, segment := range jpegSegments(data) {
		part, found := bytes.CutPrefix(segment, []byte("ICC_PROFILE\x00"))
		if marker == 0xe2 && found && len(part) >= 2 {
			parts[part[0]], count = part[2:], int(part[1])
		}
	}
	var out []byte
	for i := range count {
		part, found := parts[byte(i+1)]
		if !found {
			return nil
		}
		out = append(out, part...)
	}
	return out
}
