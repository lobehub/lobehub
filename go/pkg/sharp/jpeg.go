package picture

import (
	"encoding/binary"
	"math/bits"
)

// A baseline JPEG writer with the numbers of mozjpeg without its optimizations.
// It is new, but these parts are based on code of mozjpeg, a fork of
// libjpeg-turbo, and altered: the transform of jfdctint.c, the subsampling of
// jcsample.c, the colors of jccolor.c and jccolext.c, the quality of jcparam.c,
// the division of jcdctmgr.c, what fills up the last blocks of jcprepct.c and
// jccoefct.c, and the making of Huffman tables of jchuff.c. NOTICE has the
// authors, and licenses/README.ijg the terms.
//
//	This software is based in part on the work of the Independent JPEG Group.
//
//	Copyright (C) 1991-1998, Thomas G. Lane.
//	Copyright (C) 2009-2024, D. R. Commander.
//	Copyright (C) 2014, Mozilla Corporation.

// zigzag is the order in which coefficients are written (ITU-T T.81, figure A.6).
var zigzag = [64]uint8{
	0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
	12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
	35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
	58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
}

// The tables for quality 50, for light and for color (ITU-T T.81, tables K.1 and
// K.2).
var quantities = [2][64]int32{{
	16, 11, 10, 16, 24, 40, 51, 61,
	12, 12, 14, 19, 26, 58, 60, 55,
	14, 13, 16, 24, 40, 57, 69, 56,
	14, 17, 22, 29, 51, 87, 80, 62,
	18, 22, 37, 56, 68, 109, 103, 77,
	24, 35, 55, 64, 81, 104, 113, 92,
	49, 64, 78, 87, 103, 121, 120, 101,
	72, 92, 95, 98, 112, 100, 103, 99,
}, {
	17, 18, 24, 47, 99, 99, 99, 99,
	18, 21, 26, 66, 99, 99, 99, 99,
	24, 26, 56, 99, 99, 99, 99, 99,
	47, 66, 99, 99, 99, 99, 99, 99,
	99, 99, 99, 99, 99, 99, 99, 99,
	99, 99, 99, 99, 99, 99, 99, 99,
	99, 99, 99, 99, 99, 99, 99, 99,
	99, 99, 99, 99, 99, 99, 99, 99,
}}

// plane is one color of a JPEG, cut into blocks of coefficients.
type plane struct {
	across, down int // blocks, with those that fill up the last ones
	coefficients []int16
}

func (p *plane) block(x, y int) *[64]int16 {
	return (*[64]int16)(p.coefficients[(y*p.across+x)*64:])
}

// writeJPEG writes RGB with a quality above 50, half of the colors in both
// directions, and tables that are made for this image.
func writeJPEG(p *pixels, quality int32) []byte {
	var tables [2][64]int32
	for i := range tables {
		for k, q := range quantities[i] {
			tables[i][k] = min(max((q*(200-2*quality)+50)/100, 1), 255)
		}
	}
	light, colors := planesOf(p, &tables)

	var counts [4][257]int
	scan(light, colors, func(table int, symbol uint8, _ uint32, _ uint) { counts[table][symbol]++ })
	var codes [4]huffman
	for i := range codes {
		codes[i] = newHuffman(&counts[i])
	}

	out := []byte{0xff, 0xd8}
	segment := func(marker byte, data ...[]byte) {
		size := 2
		for _, part := range data {
			size += len(part)
		}
		out = binary.BigEndian.AppendUint16(append(out, 0xff, marker), uint16(size))
		for _, part := range data {
			out = append(out, part...)
		}
	}
	for i := range tables {
		data := []byte{byte(i)}
		for _, k := range zigzag {
			data = append(data, byte(tables[i][k]))
		}
		segment(0xdb, data)
	}
	segment(0xc0, []byte{8, byte(p.height >> 8), byte(p.height), byte(p.width >> 8), byte(p.width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1})
	for i := range codes {
		segment(0xc4, []byte{byte(i&1<<4 | i>>1)}, codes[i].counts[1:], codes[i].symbols)
	}
	segment(0xda, []byte{3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0})

	var buffer uint64
	var used uint
	scan(light, colors, func(table int, symbol uint8, value uint32, extra uint) {
		code := codes[table].codes[symbol]
		buffer = buffer<<(uint(code.size)+extra) | uint64(code.bits)<<extra | uint64(value)
		for used += uint(code.size) + extra; used >= 8; used -= 8 {
			b := byte(buffer >> (used - 8))
			if out = append(out, b); b == 0xff {
				out = append(out, 0)
			}
		}
	})
	if used > 0 {
		b := byte(buffer<<(8-used)) | 0xff>>used
		if out = append(out, b); b == 0xff {
			out = append(out, 0)
		}
	}
	return append(out, 0xff, 0xd9)
}

// planesOf converts an image to coefficients.
func planesOf(p *pixels, tables *[2][64]int32) (light *plane, colors [2]*plane) {
	half := (p.width + 1) / 2
	across, down := (half+7)/8, ((p.height+1)/2+7)/8
	light = &plane{2 * across, 2 * down, make([]int16, 4*64*across*down)}
	for i := range colors {
		colors[i] = &plane{across, down, make([]int16, 64*across*down)}
	}
	// The rows of 16 pixels, with their ends repeated up to a whole block.
	wide, narrow := 16*across, 8*across
	samples := make([]uint8, 16*wide+2*8*narrow+4*wide)
	cut := func(n int) (part []uint8) {
		part, samples = samples[:n:n], samples[n:]
		return part
	}
	y, cb, cr := cut(16*wide), cut(8*narrow), cut(8*narrow)
	pair := [2][2][]uint8{{cut(wide), cut(wide)}, {cut(wide), cut(wide)}}
	fullWidth, fullHeight := (p.width+7)/8, (p.height+7)/8
	for row := range down {
		for i := range 16 {
			line, colors := y[i*wide:][:wide], &pair[i&1]
			convertRow(p.row(min(16*row+i, p.height-1)), line, colors[0], colors[1])
			for k := p.width; k < wide; k++ {
				line[k], colors[0][k], colors[1][k] = line[p.width-1], colors[0][p.width-1], colors[1][p.width-1]
			}
			if i&1 == 0 {
				continue
			}
			for k, to := range [2][]uint8{cb, cr} {
				to = to[i/2*narrow:][:narrow]
				if 16*row+i-1 >= p.height {
					// Below the image the last row is repeated after the mean was taken.
					copy(to, [2][]uint8{cb, cr}[k][(i/2-1)*narrow:])
					continue
				}
				a, b := pair[0][k][:2*len(to)], pair[1][k][:2*len(to)]
				bias := 1
				for x := range to {
					to[x] = uint8((int(a[2*x]) + int(a[2*x+1]) + int(b[2*x]) + int(b[2*x+1]) + bias) >> 2)
					bias ^= 3
				}
			}
		}
		for i := range 2 {
			for x := range 2 * across {
				to := light.block(x, 2*row+i)
				switch {
				case 2*row+i >= fullHeight:
					// Blocks outside of the image only repeat the mean of the last one.
					to[0] = light.block(x|1, 2*row+i-1)[0]
				case x >= fullWidth:
					to[0] = light.block(x-1, 2*row+i)[0]
				default:
					transform(y[8*i*wide+8*x:], wide, &tables[0], to)
				}
			}
		}
		for x := range across {
			transform(cb[8*x:], narrow, &tables[1], colors[0].block(x, row))
			transform(cr[8*x:], narrow, &tables[1], colors[1].block(x, row))
		}
	}
	return light, colors
}

// convertRow makes YCbCr of RGB with the factors of JFIF in 1/65536.
func convertRow(row, y, cb, cr []uint8) {
	n := len(row) / 3
	y, cb, cr = y[:n], cb[:n], cr[:n]
	for i := range n {
		r, g, b := int32(row[3*i]), int32(row[3*i+1]), int32(row[3*i+2])
		y[i] = uint8((19595*r + 38470*g + 7471*b + 1<<15) >> 16)
		cb[i] = uint8((-11059*r - 21709*g + 32768*b + 128<<16 + 1<<15 - 1) >> 16)
		cr[i] = uint8((32768*r - 27439*g - 5329*b + 128<<16 + 1<<15 - 1) >> 16)
	}
}

// transform makes the coefficients of a block and divides them by the table.
func transform(samples []uint8, stride int, table *[64]int32, out *[64]int16) {
	var b [64]int32
	for i := range 8 {
		in, row := samples[i*stride:][:8], b[8*i:][:8]
		for k, v := range in {
			row[k] = int32(v) - 128
		}
		cosines(b[8*i:], 1, 13-2)
		row[0], row[4] = row[0]<<2, row[4]<<2
	}
	for i := range 8 {
		cosines(b[i:], 8, 13+2)
		b[i], b[32+i] = (b[i]+2)>>2, (b[32+i]+2)>>2
	}
	for i, v := range b {
		q := table[i] * 8
		if v < 0 {
			out[i] = int16(-((q/2 - v) / q))
		} else {
			out[i] = int16((v + q/2) / q)
		}
	}
}

// cosines is the transform of eight values after Loeffler, Ligtenberg and
// Moschytz. The first and the fifth result are not scaled.
func cosines(v []int32, step, shift int) {
	v = v[:7*step+1]
	a0, a7 := v[0]+v[7*step], v[0]-v[7*step]
	a1, a6 := v[step]+v[6*step], v[step]-v[6*step]
	a2, a5 := v[2*step]+v[5*step], v[2*step]-v[5*step]
	a3, a4 := v[3*step]+v[4*step], v[3*step]-v[4*step]

	b0, b3, b1, b2 := a0+a3, a0-a3, a1+a2, a1-a2
	round := int32(1) << (shift - 1)
	z := (b2+b3)*4433 + round
	v[0], v[4*step] = b0+b1, b0-b1
	v[2*step], v[6*step] = (z+b3*6270)>>shift, (z-b2*15137)>>shift

	z5 := (a4+a6+a5+a7)*9633 + round
	z1, z2 := (a4+a7)*-7373, (a5+a6)*-20995
	z3, z4 := (a4+a6)*-16069+z5, (a5+a7)*-3196+z5
	v[7*step] = (a4*2446 + z1 + z3) >> shift
	v[5*step] = (a5*16819 + z2 + z4) >> shift
	v[3*step] = (a6*25172 + z2 + z3) >> shift
	v[step] = (a7*12299 + z1 + z4) >> shift
}

// scan goes through the symbols in the order of the file. The tables are those
// for the mean and the other values of light, then of color.
func scan(light *plane, colors [2]*plane, use func(table int, symbol uint8, value uint32, extra uint)) {
	var last [3]int16
	for y := range colors[0].down {
		for x := range colors[0].across {
			for i := range 4 {
				last[0] = scanBlock(light.block(2*x+i&1, 2*y+i>>1), last[0], 0, use)
			}
			for i, color := range colors {
				last[1+i] = scanBlock(color.block(x, y), last[1+i], 2, use)
			}
		}
	}
}

func scanBlock(b *[64]int16, last int16, table int, use func(table int, symbol uint8, value uint32, extra uint)) int16 {
	value, size := magnitude(int32(b[0]) - int32(last))
	use(table, uint8(size), value, size)
	zeros := uint8(0)
	for _, k := range zigzag[1:] {
		if b[k] == 0 {
			zeros++
			continue
		}
		for ; zeros > 15; zeros -= 16 {
			use(table+1, 0xf0, 0, 0)
		}
		value, size := magnitude(int32(b[k]))
		use(table+1, zeros<<4|uint8(size), value, size)
		zeros = 0
	}
	if zeros > 0 {
		use(table+1, 0, 0, 0)
	}
	return b[0]
}

// magnitude gives the bits of a value and how many there are.
func magnitude(v int32) (value uint32, size uint) {
	if v < 0 {
		size = uint(bits.Len32(uint32(-v)))
		return uint32(v-1) & (1<<size - 1), size
	}
	return uint32(v), uint(bits.Len32(uint32(v)))
}

type huffman struct {
	counts  [17]uint8 // codes of a length
	symbols []uint8
	codes   [256]struct {
		bits uint16
		size uint8
	}
}

// newHuffman makes the shortest codes for symbols with these counts, like
// jpeg_gen_optimal_table of jchuff.c and annex K.2 of ITU-T T.81.
func newHuffman(all *[257]int) (h huffman) {
	var symbols, counts []int
	all[256] = 1 // takes the code with only ones, which is not allowed
	for symbol, count := range all {
		if count > 0 {
			symbols, counts = append(symbols, symbol), append(counts, count)
		}
	}
	sizes, next := make([]int, len(symbols)), make([]int, len(symbols))
	for i := range next {
		next[i] = -1
	}
	for {
		// The two rarest groups become one. The later one comes first in a tie.
		first, second := -1, -1
		for i, count := range counts {
			switch {
			case count == 0:
			case first < 0 || count <= counts[first]:
				first, second = i, first
			case second < 0 || count <= counts[second]:
				second = i
			}
		}
		if second < 0 {
			break
		}
		counts[first] += counts[second]
		counts[second] = 0
		end := first
		for sizes[end]++; next[end] >= 0; sizes[end]++ {
			end = next[end]
		}
		next[end] = second
		for i := second; i >= 0; i = next[i] {
			sizes[i]++
		}
	}
	longest := 0
	for _, size := range sizes {
		longest = max(longest, size)
	}
	// Symbols are ordered by the lengths before these are limited.
	lengths := make([]int, max(longest, 16)+1)
	for size := 1; size <= longest; size++ {
		for i, symbol := range symbols[:len(symbols)-1] {
			if sizes[i] == size {
				h.symbols = append(h.symbols, uint8(symbol))
			}
		}
	}
	for _, size := range sizes {
		lengths[size]++
	}
	for i := longest; i > 16; i-- {
		for lengths[i] > 0 {
			j := i - 2
			for lengths[j] == 0 {
				j--
			}
			lengths[i] -= 2
			lengths[i-1]++
			lengths[j+1] += 2
			lengths[j]--
		}
	}
	last := min(longest, 16)
	for lengths[last] == 0 {
		last--
	}
	lengths[last]--
	code, at := uint16(0), 0
	for size := 1; size <= 16; size++ {
		h.counts[size] = uint8(lengths[size])
		for range lengths[size] {
			c := &h.codes[h.symbols[at]]
			c.bits, c.size = code, uint8(size)
			code++
			at++
		}
		code <<= 1
	}
	return h
}
