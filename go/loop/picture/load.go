package picture

import (
	"encoding/binary"
	"image"
	"image/color"
	"image/draw"
	"math"
	"math/bits"
)

// How the rows of a JPEG get their colors (colorRow and colorRows) is based on
// jdsample.c, jdcolor.c and jdcolext.c of mozjpeg, a fork of libjpeg-turbo, and
// altered.
// NOTICE has the authors, and licenses/README.ijg the terms.
//
//	This software is based in part on the work of the Independent JPEG Group.
//
//	Copyright (C) 1991-1997, Thomas G. Lane.
//	Copyright (C) 2009-2023, D. R. Commander.

// loaded is a decoded image with 8 or 16 bits a sample. It has one band when it
// is gray, three with colors, and four when the file has an alpha channel, even
// one that hides nothing.
type loaded struct {
	size   image.Point
	format string
	narrow raster[uint8]
	wide   raster[uint16]
	frame  *webpFrame  // of a WebP, instead of the two
	planes image.Image // of a JPEG, which may be read smaller
	colors *conversion
}

// fit makes the image smaller, so that its long edge is at most edge.
func (l *loaded) fit(edge int) *pixels {
	if l.wide.row != nil {
		return fit(l.wide, edge)
	}
	source := l.narrow
	switch size := sizeOnLoad(l.format, l.size, edge); {
	case l.frame != nil && size != l.size && l.frame.scales:
		source = l.frame.scaled(size.X, size.Y)
	case l.frame != nil:
		source = l.frame.raster()
	case size != l.size:
		source = rasterOf(halved(l.planes, l.size, size), false).narrow
	}
	return fit(l.colors.on(source), edge)
}

// sizeOnLoad is the size in which sharp reads an image that has to fit an edge.
// A WebP gets its new size at once, and a large JPEG becomes smaller by a power
// of two, so that at least a factor of two is left.
func sizeOnLoad(format string, size image.Point, edge int) image.Point {
	across, down := shrinkOf(size.X, size.Y, edge)
	shrink := min(across, down)
	switch {
	case format == "webp" && shrink > 1:
		scale := 1 / shrink
		small := image.Pt(int(math.RoundToEven(float64(size.X)*scale)), int(math.RoundToEven(float64(size.Y)*scale)))
		if small.X > 0 && small.Y > 0 {
			return small
		}
	case format == "jpeg" && shrink >= 3:
		by := 1 << min(bits.Len(uint(shrink))-1, 3)
		if int(shrink) == by {
			by /= 2
		}
		return image.Pt(max(size.X/by, 1), max(size.Y/by, 1))
	}
	return size
}

func fit[T sample](source raster[T], edge int) *pixels {
	bands := source.bands
	across, down := shrinkOf(source.width, source.height, edge)
	x, y := newAxis(source.width, across, source.width), newAxis(source.height, down, strip)
	out := &pixels{x.out, y.out, max(bands, 3), make([]byte, x.out*y.out*max(bands, 3))}
	clear := bands == 4 && (across > 1 || down > 1)
	if clear {
		source = premultiplied(source)
	}
	resample(source, y, x, func(y int, row []T) {
		if clear {
			divide(row, bands)
		}
		to := out.row(y)
		if bands == 1 {
			for i, v := range row {
				b := byteOf(v)
				to[3*i], to[3*i+1], to[3*i+2] = b, b, b
			}
			return
		}
		if row, ok := any(row).([]uint8); ok {
			copy(to, row)
			return
		}
		for i, v := range row {
			to[i] = byteOf(v)
		}
	})
	return out
}

func byteOf[T sample](v T) uint8 {
	if ^T(0) == 255 {
		return uint8(v)
	}
	return uint8(uint16(v) >> 8)
}

func load(m image.Image, data []byte, format string) *loaded {
	out := &loaded{}
	if frame, ok := m.(*webpFrame); ok {
		out.frame, out.size = frame, frame.size
	} else {
		out = rasterOf(m, hasAlpha(data, format, m))
		out.size, out.planes = m.Bounds().Size(), m
	}
	out.format, out.colors = format, newConversion(profileOf(data))
	return out
}

func rasterOf(m image.Image, alpha bool) *loaded {
	b := m.Bounds()
	narrow := raster[uint8]{width: b.Dx(), height: b.Dy(), bands: 3}
	wide := raster[uint16]{width: b.Dx(), height: b.Dy(), bands: 3}
	switch m := m.(type) {
	case *image.YCbCr:
		narrow.row = colorRows(m)
		return &loaded{narrow: narrow}
	case *image.Gray:
		narrow.bands = 1
		narrow.row = func(y int, out []uint8) { copy(out, m.Pix[y*m.Stride:]) }
		return &loaded{narrow: narrow}
	case *image.Gray16:
		wide.bands = 1
		wide.row = func(y int, out []uint16) { unpack(out, m.Pix[y*m.Stride:], 2, 1) }
		return &loaded{wide: wide}
	case *image.RGBA64:
		if !alpha {
			wide.row = func(y int, out []uint16) { unpack(out, m.Pix[y*m.Stride:], 8, 3) }
			return &loaded{wide: wide}
		}
	case *image.NRGBA64:
		wide.bands = 4
		wide.row = func(y int, out []uint16) { unpack(out, m.Pix[y*m.Stride:], 8, 4) }
		return &loaded{wide: wide}
	case *image.Paletted:
		var colors [256][4]uint8
		for i, c := range m.Palette {
			n := color.NRGBAModel.Convert(c).(color.NRGBA)
			colors[i] = [4]uint8{n.R, n.G, n.B, n.A}
		}
		if alpha {
			narrow.bands = 4
		}
		narrow.row = func(y int, out []uint8) {
			for x, i := range m.Pix[y*m.Stride:][:b.Dx()] {
				copy(out[x*narrow.bands:][:narrow.bands], colors[i][:])
			}
		}
		return &loaded{narrow: narrow}
	case *image.RGBA:
		if !alpha {
			narrow.row = func(y int, out []uint8) { opaque(out, m.Pix[y*m.Stride:]) }
			return &loaded{narrow: narrow}
		}
	case *image.NRGBA:
		if alpha {
			narrow.bands = 4
			narrow.row = func(y int, out []uint8) { copy(out, m.Pix[y*m.Stride:]) }
		} else {
			narrow.row = func(y int, out []uint8) { opaque(out, m.Pix[y*m.Stride:]) }
		}
		return &loaded{narrow: narrow}
	}
	plain := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(plain, plain.Rect, m, b.Min, draw.Src)
	return rasterOf(plain, alpha)
}

// unpack reads samples of two bytes from pixels of size bytes.
func unpack(out []uint16, data []uint8, size, bands int) {
	for i := 0; i < len(out); i += bands {
		for band := range bands {
			out[i+band] = uint16(data[2*band])<<8 | uint16(data[2*band+1])
		}
		data = data[size:]
	}
}

func opaque(out, data []uint8) {
	n := len(out) / 3
	data = data[:4*n]
	for i := range n {
		to, from := out[3*i:][:3], data[4*i:][:3]
		to[0], to[1], to[2] = from[0], from[1], from[2]
	}
}

// colorRows converts the planes of a JPEG with the factors of JFIF in 1/65536.
func colorRows(m *image.YCbCr) func(y int, out []uint8) {
	width := m.Rect.Dx()
	cb, cr := make([]uint8, width+1), make([]uint8, width+1)
	kept := -1
	return func(y int, out []uint8) {
		if kept != y {
			kept = y
			colorRow(m, m.Cb, y, cb)
			colorRow(m, m.Cr, y, cr)
		}
		out = out[:3*width]
		for x, l := range m.Y[y*m.YStride:][:width] {
			l, u, v := int32(l)<<16+1<<15, int32(cb[x])-128, int32(cr[x])-128
			to := out[3*x:][:3]
			to[0] = limited(l + 91881*v)
			to[1] = limited(l - 22554*u - 46802*v)
			to[2] = limited(l + 116130*u)
		}
	}
}

// halved reads the planes of a JPEG smaller. libjpeg leaves out the parts of
// the cosine transform that vanish in the mean of neighbors, so those means are
// the same. It takes half of a plane that already has half the size.
func halved(m image.Image, size, small image.Point) image.Image {
	by := 1
	for max(size.X/by, 1) != small.X || max(size.Y/by, 1) != small.Y {
		by *= 2
	}
	switch m := m.(type) {
	case *image.Gray:
		return &image.Gray{Pix: means(m.Pix, m.Stride, small, by), Stride: small.X, Rect: image.Rectangle{Max: small}}
	case *image.YCbCr:
		out := &image.YCbCr{Y: means(m.Y, m.YStride, small, by), YStride: small.X, SubsampleRatio: m.SubsampleRatio, Rect: image.Rectangle{Max: small}}
		chroma := small
		switch m.SubsampleRatio {
		case image.YCbCrSubsampleRatio444:
		case image.YCbCrSubsampleRatio420:
			by /= 2
			out.SubsampleRatio = image.YCbCrSubsampleRatio444
		case image.YCbCrSubsampleRatio422:
			chroma.X = (small.X + 1) / 2
		case image.YCbCrSubsampleRatio440:
			chroma.Y = (small.Y + 1) / 2
		default:
			return smaller(m, small, by)
		}
		out.Cb, out.Cr, out.CStride = means(m.Cb, m.CStride, chroma, by), means(m.Cr, m.CStride, chroma, by), chroma.X
		return out
	}
	return smaller(m, small, by)
}

// smaller reads an image with rare planes.
func smaller(m image.Image, small image.Point, by int) image.Image {
	source := rasterOf(m, false).narrow
	out := image.NewNRGBA(image.Rectangle{Max: small})
	resample(source, &axis{in: source.height, out: small.Y, box: by}, &axis{in: source.width, out: small.X, box: by}, func(y int, row []uint8) {
		for x := range small.X {
			to := out.Pix[y*out.Stride+4*x:][:4]
			copy(to[:3], row[x*source.bands:])
			to[3] = 255
		}
	})
	return out
}

// means makes one sample of a square. The last squares may reach into the
// padding of a plane, but not beyond it.
func means(plane []uint8, stride int, size image.Point, by int) []uint8 {
	out := make([]uint8, size.X*size.Y)
	rows := (len(plane) + stride - 1) / stride
	for y := range size.Y {
		for x := range size.X {
			sum := 0
			for i := range by {
				row := plane[min(y*by+i, rows-1)*stride:]
				for k := range by {
					sum += int(row[min(x*by+k, stride-1, len(row)-1)])
				}
			}
			out[y*size.X+x] = uint8((sum + by*by/2) / (by * by))
		}
	}
	return out
}

func limited(v int32) uint8 { return uint8(min(max(v>>16, 0), 255)) }

// colorRow gives a row of a color plane its full width. Between two samples
// the nearer one counts three times, like in libjpeg.
func colorRow(m *image.YCbCr, plane []uint8, y int, out []uint8) {
	halfWidth, halfHeight := false, false
	switch m.SubsampleRatio {
	case image.YCbCrSubsampleRatio444:
	case image.YCbCrSubsampleRatio422:
		halfWidth = true
	case image.YCbCrSubsampleRatio420:
		halfWidth, halfHeight = true, true
	case image.YCbCrSubsampleRatio440:
		halfHeight = true
	default:
		for x := range m.Rect.Dx() {
			out[x] = plane[m.COffset(x, y)]
		}
		return
	}
	width, height := m.Rect.Dx(), m.Rect.Dy()
	if halfWidth {
		width = (width + 1) / 2
	}
	if !halfHeight {
		near := plane[y*m.CStride:][:width]
		switch {
		case !halfWidth:
			copy(out, near)
		case width <= 2:
			for x := range out[:2*width] {
				out[x] = near[x/2]
			}
		default:
			for x, v := range near {
				v := int(v) * 3
				out[2*x] = uint8((v + int(near[max(x-1, 0)]) + 1) >> 2)
				out[2*x+1] = uint8((v + int(near[min(x+1, width-1)]) + 2) >> 2)
			}
		}
		return
	}
	last := (height+1)/2 - 1
	near, bias := y/2, 1
	far := max(near-1, 0)
	if y&1 == 1 {
		far, bias = min(near+1, last), 2
	}
	a, b := plane[near*m.CStride:][:width], plane[far*m.CStride:][:width]
	switch {
	case !halfWidth:
		for x := range a {
			out[x] = uint8((int(a[x])*3 + int(b[x]) + bias) >> 2)
		}
	case width <= 2:
		for x := range out[:2*width] {
			out[x] = a[x/2]
		}
	default:
		before, here := 0, int(a[0])*3+int(b[0])
		before = here
		for x := range a {
			after := here
			if x+1 < width {
				after = int(a[x+1])*3 + int(b[x+1])
			}
			out[2*x] = uint8((here*3 + before + 8) >> 4)
			out[2*x+1] = uint8((here*3 + after + 7) >> 4)
			before, here = here, after
		}
	}
}

// hasAlpha tells whether a file says that it has an alpha channel.
func hasAlpha(data []byte, format string, m image.Image) bool {
	switch format {
	case "jpeg":
		return false
	case "tiff":
		switch m.(type) {
		case *image.NRGBA, *image.NRGBA64:
			return true
		}
		m, ok := m.(interface{ Opaque() bool })
		return !ok || !m.Opaque()
	case "gif":
		return gifHasAlpha(data)
	case "png":
		if len(data) > 25 && data[25]&4 != 0 {
			return true
		}
		for name := range pngChunks(data) {
			if name == "tRNS" {
				return true
			}
			if name == "IDAT" {
				return false
			}
		}
		return false
	}
	return true
}

// gifHasAlpha tells whether any picture of a GIF has a transparent color.
func gifHasAlpha(data []byte) bool {
	skip := func(n int) { data = data[min(n, len(data)):] }
	table := func(flags byte) {
		if flags&0x80 != 0 {
			skip(3 << (flags&7 + 1))
		}
	}
	if len(data) < 13 {
		return false
	}
	flags := data[10]
	skip(13)
	table(flags)
	for len(data) > 10 {
		switch data[0] {
		case 0x21:
			if data[1] == 0xf9 && data[3]&1 != 0 {
				return true
			}
			skip(2)
		case 0x2c:
			flags := data[9]
			skip(10)
			table(flags)
			skip(1)
		default:
			return false
		}
		for len(data) > 0 && data[0] != 0 {
			skip(1 + int(data[0]))
		}
		skip(1)
	}
	return false
}

// density is the resolution of a file for the pHYs chunk of a PNG.
func density(data []byte) uint32 {
	for name, chunk := range pngChunks(data) {
		if name == "pHYs" && len(chunk) == 9 {
			value := binary.BigEndian.Uint32(chunk)
			if chunk[8] != 1 {
				value *= 1000
			}
			return value
		}
	}
	return 1000
}
