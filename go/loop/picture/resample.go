package picture

import (
	"math"
	"math/bits"
)

// Scaling with the numbers of libvips, which is behind sharp: Lanczos weights
// in fixed point, first down, then across.

const (
	phases     = 64 // places between two samples that have weights of their own
	weightBits = 12
)

type sample interface{ uint8 | uint16 }

// raster gives rows of samples without padding. A row may be asked for again.
type raster[T sample] struct {
	width, height, bands int
	row                  func(y int, out []T)
}

// pixels are rows of bytes without padding.
type pixels struct {
	width, height, bands int
	data                 []byte
}

func (p *pixels) row(y int) []byte {
	stride := p.width * p.bands
	return p.data[y*stride:][:stride:stride]
}

// flat puts an image with an alpha channel on black.
func (p *pixels) flat() *pixels {
	if p.bands != 4 {
		return p
	}
	out := &pixels{p.width, p.height, 3, make([]byte, p.width*p.height*3)}
	for i, k := 0, 0; i < len(p.data); i, k = i+4, k+3 {
		alpha := int(p.data[i+3])
		for band := range 3 {
			out.data[k+band] = uint8(int(p.data[i+band]) * alpha / 255)
		}
	}
	return out
}

// turned applies an EXIF orientation.
func (p *pixels) turned(how int) *pixels {
	if how < 2 || how > 8 {
		return p
	}
	w, h := p.width, p.height
	out := &pixels{w, h, p.bands, make([]byte, len(p.data))}
	if how >= 5 {
		out.width, out.height = h, w
	}
	for y := range h {
		for x := range w {
			a, b := x, y
			switch how {
			case 2:
				a = w - 1 - x
			case 3:
				a, b = w-1-x, h-1-y
			case 4:
				b = h - 1 - y
			case 5:
				a, b = y, x
			case 6:
				a, b = h-1-y, x
			case 7:
				a, b = h-1-y, w-1-x
			case 8:
				a, b = y, w-1-x
			}
			copy(out.data[(b*out.width+a)*p.bands:][:p.bands], p.data[(y*w+x)*p.bands:])
		}
	}
	return out
}

// axis is how one direction becomes smaller: runs of box samples become their
// mean, and weights do the rest.
type axis struct {
	in, out, box int
	reach        int    // samples with a weight on each side of the middle one
	spans        []span // for every sample of the result, nil without weights
}

// span is what a sample of the result is made of. The first sample to weigh may
// lie outside of the image.
type span struct {
	first   int
	weights []int32
}

// shrinkOf is by how much both sides become smaller.
func shrinkOf(width, height, edge int) (across, down float64) {
	shrink := max(1, float64(max(width, height))/float64(edge))
	return min(shrink, float64(width)), min(shrink, float64(height))
}

func newSize(n int, shrink float64) int { return int(float64(n)/shrink + 0.5) }

// newAxis plans one direction. The middles of the results are a ratio apart.
func newAxis(n int, shrink float64, run int) *axis {
	shrink = 1 / (1 / shrink) // libvips is given the reciprocal.
	a := &axis{in: n, out: n, box: 1}
	if shrink <= 1 {
		return a
	}
	a.out = newSize(n, shrink)
	a.box = max(1, n/(2*a.out)) // leaves at least a factor of two to the weights
	ratio := shrink / float64(a.box)
	if ratio == 1 {
		return a
	}
	a.reach = int(math.RoundToEven(3 * ratio))
	a.spans = make([]span, a.out)
	// The size was rounded, so the results cover a little more or less than there
	// is. Both ends share the difference.
	surplus := (float64(float64(a.out)*shrink) - float64(n)) / float64(a.box)
	// In exact numbers a middle is (i+0.5)*ratio - surplus/2. When that lies on the
	// border of two samples or phases, the rounding decides. So the steps are those
	// of libvips on x86-64, which LobeHub runs on: this order, one product for each
	// run of results and sums within it, and products that are converted, which
	// keeps arm64 from rounding once instead of twice.
	origin := (1+surplus)/2 - 1
	var table [phases + 1][]int32
	middle := 0.0
	for i := range a.spans {
		if i%run == 0 {
			middle = float64((float64(i)+0.5)*ratio) - 0.5 - origin
		} else {
			middle += ratio
		}
		whole, part := math.Modf(middle)
		phase := int(math.Round(part * phases))
		if table[phase] == nil {
			table[phase] = kernel(float64(phase)/phases, ratio, a.reach)
		}
		a.spans[i] = span{int(whole) - a.reach, table[phase]}
	}
	return a
}

// kernel gives the weights of the samples around a point, which lies at a part
// of the middle one. The middle of a sample is at its half.
func kernel(part, ratio float64, reach int) []int32 {
	heights, total := make([]float64, 2*reach+1), 0.0
	for k := range heights {
		heights[k] = lanczos((float64(k-reach) + 0.5 - part) / ratio)
		total += heights[k]
	}
	weights := make([]int32, len(heights))
	for k, height := range heights {
		weights[k] = int32(height * (1 << weightBits) / total)
	}
	return weights
}

// lanczos is sharp's default filter: sin(a)/a for a = πx, times the same for a
// third of it, up to a distance of three.
func lanczos(x float64) float64 {
	if math.Abs(x) > 3 {
		return 0
	}
	height := 1.0
	for _, a := range [...]float64{x * math.Pi, x / 3 * math.Pi} {
		if a != 0 {
			height *= math.Sin(a) / a
		}
	}
	return height
}

// boxed is the number of samples after the means.
func (a *axis) boxed() int { return (a.in + a.box - 1) / a.box }

// mean divides a sum of box samples.
func mean[T sample](sum uint32, box int) T {
	sum += uint32(box / 2)
	if full := ^T(0); full == 255 {
		return T(uint64(sum) * uint64(1<<24/box) >> 24)
	}
	return T(sum / uint32(box))
}

func clip[T sample](sum int32) T {
	return T(min(max((sum+1<<(weightBits-1))>>weightBits, 0), int32(^T(0))))
}

// libvips makes the rows in strips, and then the columns in tiles.
const (
	strip = 10
	tile  = 128
)

// resample makes the rows of a smaller image, from top to bottom.
func resample[T sample](source raster[T], down, across *axis, use func(y int, row []T)) {
	stride := source.width * source.bands
	lines := newLines(source, down)
	line, sums := make([]T, stride), make([]int32, stride)
	out := make([]T, across.out*source.bands)
	narrow := newNarrower[T](across, source.bands)
	for y := range down.out {
		row := line
		if down.spans == nil {
			row = lines.get(y)
		} else {
			first, weights := down.spans[y].first, down.spans[y].weights
			clear(sums)
			for i := 0; i < len(weights); i += 4 {
				weigh(sums, weights[i:min(i+4, len(weights))], lines, first+i)
			}
			for i, sum := range sums {
				row[i] = clip[T](sum)
			}
		}
		if across.box > 1 || across.spans != nil {
			narrow.row(row, out)
			row = out
		}
		use(y, row)
	}
}

// weigh adds up to four rows, each with its own weight.
func weigh[T sample](sums []int32, weights []int32, lines *lines[T], first int) {
	a := lines.get(first)[:len(sums)]
	if len(weights) < 4 {
		for i, w := range weights {
			for k, v := range lines.get(first + i)[:len(sums)] {
				sums[k] += w * int32(v)
			}
		}
		return
	}
	b, c, d := lines.get(first + 1)[:len(sums)], lines.get(first + 2)[:len(sums)], lines.get(first + 3)[:len(sums)]
	wa, wb, wc, wd := weights[0], weights[1], weights[2], weights[3]
	for k := range sums {
		sums[k] += wa*int32(a[k]) + wb*int32(b[k]) + wc*int32(c[k]) + wd*int32(d[k])
	}
}

// lines keeps the last rows of a source after the means.
type lines[T sample] struct {
	source raster[T]
	axis   *axis
	size   int
	kept   [][]T
	number []int
	sums   []uint32
}

func newLines[T sample](source raster[T], a *axis) *lines[T] {
	l := &lines[T]{source: source, axis: a, size: a.boxed()}
	// A power of two makes the place of a row cheap to find.
	count := 1 << bits.Len(uint(2*a.reach+1))
	l.kept, l.number = make([][]T, count), make([]int, count)
	stride := source.width * source.bands
	all := make([]T, count*stride)
	for i := range l.kept {
		l.kept[i], l.number[i] = all[i*stride:][:stride:stride], -1
	}
	if a.box > 1 {
		l.sums = make([]uint32, stride)
	}
	return l
}

// get gives a row. The first and the last one go on outside of the image.
func (l *lines[T]) get(y int) []T {
	y = min(max(y, 0), l.size-1)
	place := y & (len(l.kept) - 1)
	row := l.kept[place]
	if l.number[place] == y {
		return row
	}
	l.number[place] = y
	box := l.axis.box
	if box == 1 {
		l.source.row(y, row)
		return row
	}
	clear(l.sums)
	for i := range box {
		l.source.row(min(y*box+i, l.source.height-1), row)
		for k, v := range row {
			l.sums[k] += uint32(v)
		}
	}
	for k, sum := range l.sums {
		row[k] = mean[T](sum, box)
	}
	return row
}

// narrower makes rows shorter.
type narrower[T sample] struct {
	*axis
	bands  int
	lead   int // samples before the first one of the row
	padded []T // the row with the samples that are missing at its ends
}

func newNarrower[T sample](a *axis, bands int) *narrower[T] {
	lead := 2*a.reach + 1
	return &narrower[T]{axis: a, bands: bands, lead: lead, padded: make([]T, (a.boxed()+2*lead)*bands)}
}

func (n *narrower[T]) row(in, out []T) {
	bands := n.bands
	inside := n.padded[n.lead*bands:][:n.boxed()*bands]
	if n.box == 1 {
		copy(inside, in)
	} else {
		for x := range n.boxed() {
			for band := range bands {
				sum := uint32(0)
				for i := range n.box {
					sum += uint32(in[min(x*n.box+i, n.in-1)*bands+band])
				}
				inside[x*bands+band] = mean[T](sum, n.box)
			}
		}
	}
	if n.spans == nil {
		copy(out, inside)
		return
	}
	last := len(n.padded) - n.lead*bands
	for i := range n.lead * bands {
		n.padded[i] = inside[i%bands]
		n.padded[last+i] = inside[len(inside)-bands+i%bands]
	}
	switch bands {
	case 3:
		for x, span := range n.spans {
			var a, b, c int32
			samples := n.padded[(span.first+n.lead)*3:][:3*len(span.weights)]
			for _, w := range span.weights {
				a += w * int32(samples[0])
				b += w * int32(samples[1])
				c += w * int32(samples[2])
				samples = samples[3:]
			}
			to := out[3*x:][:3]
			to[0], to[1], to[2] = clip[T](a), clip[T](b), clip[T](c)
		}
	case 4:
		for x, span := range n.spans {
			var a, b, c, d int32
			samples := n.padded[(span.first+n.lead)*4:][:4*len(span.weights)]
			for _, w := range span.weights {
				a += w * int32(samples[0])
				b += w * int32(samples[1])
				c += w * int32(samples[2])
				d += w * int32(samples[3])
				samples = samples[4:]
			}
			to := out[4*x:][:4]
			to[0], to[1], to[2], to[3] = clip[T](a), clip[T](b), clip[T](c), clip[T](d)
		}
	default:
		for x, span := range n.spans {
			for band := range bands {
				sum := int32(0)
				for i, w := range span.weights {
					sum += w * int32(n.padded[(span.first+n.lead+i)*bands+band])
				}
				out[x*bands+band] = clip[T](sum)
			}
		}
	}
}

// premultiplied makes clear pixels weigh less. The last band is the alpha.
func premultiplied[T sample](source raster[T]) raster[T] {
	row, bands := source.row, source.bands
	source.row = func(y int, out []T) {
		row(y, out)
		for i := bands - 1; i < len(out); i += bands {
			if alpha := out[i]; alpha != ^T(0) {
				brighten(out[i+1-bands:i], float32(float64(alpha)/float64(^T(0))))
			}
		}
	}
	return source
}

// divide undoes premultiplied for a row.
func divide[T sample](row []T, bands int) {
	for i := bands - 1; i < len(row); i += bands {
		switch colors, alpha := row[i+1-bands:i], row[i]; alpha {
		case 0:
			clear(colors)
		case ^T(0):
		default:
			brighten(colors, float32(float64(^T(0))/float64(alpha)))
		}
	}
}

// brighten multiplies the colors of a pixel and rounds down.
func brighten[T sample](colors []T, by float32) {
	for i, v := range colors {
		colors[i] = T(min(float32(v)*by, float32(^T(0))))
	}
}
