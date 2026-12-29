package picture

// The scaling, the chroma and the colors are translations from libwebp 1.6
// (rescaler_utils.c, rescaler.c, upsampling.c, yuv.h and alpha_processing.c).
// NOTICE has the years of each file. The reading of the file is new.
//
//	Copyright (c) 2010, Google Inc. All rights reserved.
//
//	Redistribution and use in source and binary forms, with or without
//	modification, are permitted provided that the following conditions are
//	met:
//
//	  * Redistributions of source code must retain the above copyright
//	    notice, this list of conditions and the following disclaimer.
//
//	  * Redistributions in binary form must reproduce the above copyright
//	    notice, this list of conditions and the following disclaimer in
//	    the documentation and/or other materials provided with the
//	    distribution.
//
//	  * Neither the name of Google nor the names of its contributors may
//	    be used to endorse or promote products derived from this software
//	    without specific prior written permission.
//
//	THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
//	"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
//	LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
//	A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
//	HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
//	SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
//	LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
//	DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
//	THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
//	(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
//	OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"

	"golang.org/x/image/webp"
)

// sharp lets libwebp make a WebP smaller while it is decoded: luma and chroma
// each on their own, by areas instead of with Lanczos. This repeats the numbers
// of libwebp 1.6. One thing is missing: below three quarters of the size
// libwebp skips the filter that hides block edges, and Go's decoder cannot.

// webpFrame is a picture, or the first one of an animation.
type webpFrame struct {
	image.Image               // the samples as Go read them
	size, at      image.Point // the canvas, and where the frame lies on it
	alpha, scales bool        // scales: every frame has the size of the canvas
}

// decodeWebP reads a file. When there is an alpha channel, and when an animation
// can be scaled as it is read, is decided like in libvips. The size is the one
// that was checked, because a file may have a second header.
func decodeWebP(data []byte, width, height int) (*webpFrame, error) {
	frame := &webpFrame{size: image.Pt(width, height), scales: true}
	moving, first := false, []byte(nil)
	for name, chunk := range webPChunks(data) {
		switch {
		case name == "VP8X" && len(chunk) >= 10:
			moving, frame.alpha = moving || chunk[0]&2 != 0, frame.alpha || chunk[0]&0x10 != 0
		case name == "VP8L" && len(chunk) > 4:
			frame.alpha = frame.alpha || chunk[4]&0x10 != 0
		case name == "ANMF" && len(chunk) > 16 && moving:
			at, size := image.Pt(2*uint24(chunk), 2*uint24(chunk[3:])), image.Pt(uint24(chunk[6:])+1, uint24(chunk[9:])+1)
			if first == nil {
				first, frame.at = chunk, at
				if at.X+size.X > width || at.Y+size.Y > height {
					return nil, errors.New("a frame is outside of the image")
				}
			}
			frame.scales = frame.scales && size == frame.size
			inner := chunk[16:]
			frame.alpha = frame.alpha || size != frame.size || bytes.HasPrefix(inner, []byte("ALPH")) ||
				bytes.HasPrefix(inner, []byte("VP8L")) && len(inner) > 12 && inner[12]&0x10 != 0
		}
	}
	if first != nil {
		// The decoder reads single pictures, so the first one gets a file of its own.
		head := append([]byte("VP8X\x0a\x00\x00\x00\x00\x00\x00\x00"), first[6:12]...)
		if bytes.HasPrefix(first[16:], []byte("ALPH")) {
			head[8] = 0x10
		}
		body := append([]byte("WEBP"), append(head, first[16:]...)...)
		data = append(binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body))), body...)
	}
	m, err := webp.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	frame.Image = m
	if own := m.Bounds().Size(); first == nil {
		frame.size = own
	} else if frame.at.X+own.X > width || frame.at.Y+own.Y > height {
		return nil, errors.New("a frame is outside of the image")
	}
	return frame, nil
}

func uint24(b []byte) int { return int(b[0]) | int(b[1])<<8 | int(b[2])<<16 }

// webPChunks walks the chunks of a RIFF file.
func webPChunks(data []byte) func(yield func(string, []byte) bool) {
	return func(yield func(string, []byte) bool) {
		if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
			return
		}
		for rest := data[12:]; len(rest) >= 8; {
			size := int(binary.LittleEndian.Uint32(rest[4:]))
			if size > len(rest)-8 || !yield(string(rest[:4]), rest[8:8+size]) {
				return
			}
			rest = rest[min(len(rest), 8+size+size&1):]
		}
	}
}

// planes are the samples of a frame: Y, Cb, Cr and maybe alpha of a lossy one,
// or the pixels of a lossless one.
func (f *webpFrame) planes() (yuv *image.YCbCr, alpha []uint8, stride int, pixels *image.NRGBA) {
	switch m := f.Image.(type) {
	case *image.YCbCr:
		return m, nil, 0, nil
	case *image.NYCbCrA:
		return &m.YCbCr, m.A, m.AStride, nil
	case *image.NRGBA:
		return nil, nil, 0, m
	}
	return nil, nil, 0, image.NewNRGBA(f.Bounds())
}

func (f *webpFrame) bands() int {
	if f.alpha {
		return 4
	}
	return 3
}

// raster gives the canvas in its own size.
func (f *webpFrame) raster() raster[uint8] {
	size, bands := f.Bounds().Size(), f.bands()
	yuv, alpha, stride, pixels := f.planes()
	u, v := make([]uint8, size.X), make([]uint8, size.X)
	row := func(y int, out []uint8) {
		if pixels != nil {
			from := pixels.Pix[y*pixels.Stride:]
			for x := range size.X {
				copy(out[x*bands:][:bands], from[4*x:])
			}
			return
		}
		smoothRow(yuv.Cb, yuv.CStride, y, size, u)
		smoothRow(yuv.Cr, yuv.CStride, y, size, v)
		if alpha != nil {
			alpha := alpha[y*stride:][:size.X]
			videoRow(yuv.Y[y*yuv.YStride:][:size.X], u, v, alpha, out, bands)
			return
		}
		videoRow(yuv.Y[y*yuv.YStride:][:size.X], u, v, nil, out, bands)
	}
	if size == f.size {
		return raster[uint8]{size.X, size.Y, bands, row}
	}
	return raster[uint8]{f.size.X, f.size.Y, bands, func(y int, out []uint8) {
		clear(out)
		if y -= f.at.Y; y >= 0 && y < size.Y {
			row(y, out[f.at.X*bands:][:size.X*bands])
		}
	}}
}

// scaled gives the canvas in another size. Its rows have to be read in order.
func (f *webpFrame) scaled(width, height int) raster[uint8] {
	size, bands := f.Bounds().Size(), f.bands()
	yuv, alpha, stride, pixels := f.planes()
	if pixels != nil {
		return kept(raster[uint8]{width, height, bands, scaledPixels(pixels, width, height, bands)})
	}
	plane := func(data []uint8, stride, w, h int) func() []uint8 {
		s, out := newAreas(w, h, width, height, 1), make([]uint8, width)
		return func() []uint8 {
			s.next(func(y int) []uint8 { return data[y*stride:][:w] }, out)
			return out
		}
	}
	y := plane(yuv.Y, yuv.YStride, size.X, size.Y)
	u := plane(yuv.Cb, yuv.CStride, (size.X+1)/2, (size.Y+1)/2)
	v := plane(yuv.Cr, yuv.CStride, (size.X+1)/2, (size.Y+1)/2)
	a := func() []uint8 { return nil }
	if alpha != nil {
		a = plane(alpha, stride, size.X, size.Y)
	}
	return kept(raster[uint8]{width, height, bands, func(_ int, out []uint8) { videoRow(y(), u(), v(), a(), out, bands) }})
}

// kept stores a small image, because its rows may be asked for in any order.
func kept(source raster[uint8]) raster[uint8] {
	all := &pixels{source.width, source.height, source.bands, make([]byte, source.width*source.height*source.bands)}
	for y := range source.height {
		source.row(y, all.row(y))
	}
	source.row = func(y int, out []uint8) { copy(out, all.row(y)) }
	return source
}

// scaledPixels weighs the colors of a lossless picture by their alpha.
func scaledPixels(m *image.NRGBA, width, height, bands int) func(y int, out []uint8) {
	size := m.Bounds().Size()
	s, line, small := newAreas(size.X, size.Y, width, height, 4), make([]uint8, 4*size.X), make([]uint8, 4*width)
	return func(_ int, out []uint8) {
		s.next(func(y int) []uint8 {
			copy(line, m.Pix[y*m.Stride:])
			for p := line; len(p) >= 4; p = p[4:] {
				if p[3] != 255 {
					weighed(p, uint32(p[3])*(1<<24/255))
				}
			}
			return line
		}, small)
		for x := range width {
			p := small[4*x:][:4]
			switch p[3] {
			case 255:
			case 0:
				p[0], p[1], p[2] = 0, 0, 0
			default:
				weighed(p, 255<<24/uint32(p[3]))
			}
			copy(out[x*bands:][:bands], p)
		}
	}
}

func weighed(p []uint8, factor uint32) {
	for i, v := range p[:3] {
		p[i] = uint8((uint32(v)*factor + 1<<23) >> 24)
	}
}

// videoRow makes colors of a row of samples, which use the range of video.
func videoRow(y, u, v, alpha, out []uint8, bands int) {
	for x, l := range y {
		l, u, v := int32(l)*19077>>8, int32(u[x]), int32(v[x])
		to := out[x*bands:][:bands]
		to[0] = videoByte(l + v*26149>>8 - 14234)
		to[1] = videoByte(l - u*6419>>8 - v*13320>>8 + 8708)
		to[2] = videoByte(l + u*33050>>8 - 17685)
		if bands == 4 {
			to[3] = 255
			if alpha != nil {
				to[3] = alpha[x]
			}
		}
	}
}

func videoByte(v int32) uint8 { return uint8(min(max(v>>6, 0), 255)) }

// smoothRow gives a row of chroma its full width: of the four samples around a
// pixel the nearest one counts most.
func smoothRow(plane []uint8, stride, y int, size image.Point, out []uint8) {
	width := (size.X + 1) / 2
	near, far := y/2, max(y/2-1, 0)
	if y&1 == 1 {
		far = min(near+1, (size.Y+1)/2-1)
	}
	a, b := plane[near*stride:][:width], plane[far*stride:][:width]
	out[0] = uint8((3*int(a[0]) + int(b[0]) + 2) >> 2)
	for k := 1; k < width; k++ {
		left, right, farLeft, farRight := int(a[k-1]), int(a[k]), int(b[k-1]), int(b[k])
		sum := left + right + farLeft + farRight + 8
		out[2*k-1] = uint8(((sum+2*(right+farLeft))>>3 + left) >> 1)
		if 2*k < len(out) {
			out[2*k] = uint8(((sum+2*(left+farRight))>>3 + right) >> 1)
		}
	}
	if size.X&1 == 0 {
		out[size.X-1] = uint8((3*int(a[width-1]) + int(b[width-1]) + 2) >> 2)
	}
}

// areas is the scaler of libwebp: a smaller side takes the mean of the area
// below a sample, and a larger one, as chroma may need, lies between two.
type areas struct {
	width, height, outWidth, outHeight, bands int
	wider, higher                             bool
	xAdd, xSub, yAdd, ySub, left              int
	scaleX, scaleY, scale                     uint32
	read                                      int
	sum, line                                 []uint32
}

func fraction(x, y uint64) uint32 { return uint32(x << 32 / y) }

// rounded is a product with 32 bits after the point.
func rounded(x, y uint32) uint32 { return uint32((uint64(x)*uint64(y) + 1<<31) >> 32) }

func newAreas(width, height, outWidth, outHeight, bands int) *areas {
	s := &areas{width: width, height: height, outWidth: outWidth, outHeight: outHeight, bands: bands, wider: width < outWidth, higher: height < outHeight}
	s.xAdd, s.xSub, s.yAdd, s.ySub = width, outWidth, height, outHeight
	if s.wider {
		s.xAdd, s.xSub = outWidth-1, width-1
	} else {
		s.scaleX = fraction(1, uint64(outWidth))
	}
	if s.higher {
		s.yAdd, s.ySub = height-1, outHeight-1
		s.left, s.scaleY = s.ySub, fraction(1, uint64(s.xAdd))
	} else {
		s.left, s.scaleY = s.yAdd, fraction(1, uint64(s.ySub))
		// It is 0 when the ratio is 1, which export knows.
		s.scale = fraction(uint64(outHeight), uint64(s.xAdd)*uint64(s.yAdd))
	}
	s.sum, s.line = make([]uint32, outWidth*bands), make([]uint32, outWidth*bands)
	return s
}

// next reads the rows that the next row of the smaller image needs.
func (s *areas) next(row func(y int) []uint8, out []uint8) {
	for s.left > 0 {
		if s.higher {
			s.sum, s.line = s.line, s.sum
		}
		s.take(row(min(s.read, s.height-1)))
		s.read++
		if !s.higher {
			for i, v := range s.line {
				s.sum[i] += v
			}
		}
		s.left -= s.ySub
	}
	s.give(out)
	s.left += s.yAdd
}

func (s *areas) take(row []uint8) {
	for band := range s.bands {
		in := band
		if s.wider {
			rest, left := s.xAdd, uint32(row[in])
			right := left
			if s.width > 1 {
				right = uint32(row[in+s.bands])
			}
			in += s.bands
			for x := band; ; {
				s.line[x] = right*uint32(s.xAdd) + (left-right)*uint32(rest)
				if x += s.bands; x >= len(s.line) {
					break
				}
				if rest -= s.xSub; rest < 0 {
					in += s.bands
					left, right = right, uint32(row[in])
					rest += s.xAdd
				}
			}
			continue
		}
		sum, rest := uint32(0), 0
		for x := band; x < len(s.line); x += s.bands {
			last := uint32(0)
			for rest += s.xAdd; rest > 0; rest -= s.xSub {
				last = uint32(row[in])
				sum += last
				in += s.bands
			}
			part := last * uint32(-rest)
			s.line[x] = sum*uint32(s.xSub) - part
			sum = rounded(part, s.scaleX)
		}
	}
}

func (s *areas) give(out []uint8) {
	switch {
	case s.higher:
		b := fraction(uint64(-s.left), uint64(s.ySub))
		a := 1<<32 - uint64(b)
		for i, v := range s.line {
			if s.left != 0 {
				v = uint32((a*uint64(v) + uint64(b)*uint64(s.sum[i]) + 1<<31) >> 32)
			}
			out[i] = uint8(min(rounded(v, s.scaleY), 255))
		}
	case s.scale == 0:
		for i, v := range s.sum {
			out[i], s.sum[i] = uint8(v), 0
		}
	default:
		part := s.scaleY * uint32(-s.left)
		for i, v := range s.sum {
			rest := uint32(uint64(s.line[i]) * uint64(part) >> 32)
			out[i] = uint8(min(rounded(v-rest, s.scale), 255))
			s.sum[i] = rest
		}
	}
}
