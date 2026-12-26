package picture

// This file is a Go translation of the parts of zlib-ng 2.2.5 that compress at
// level 6: deflate.c, deflate_p.h, deflate_medium.c, insert_string.c,
// insert_string_tpl.h, match_tpl.h, trees.c, slide_hash_c.c and compare256_c.c.
// It is an altered version, not the original software. NOTICE has the authors of
// each file.
//
//	(C) 1995-2024 Jean-loup Gailly and Mark Adler
//	(C) 2013 Intel Corporation. All rights reserved.
//	(C) 2014-2021 Konstantin Nosov
//	(C) 2016 12Sided Technology, LLC.
//	(C) 2020 Nathan Moinvaziri
//
//	This software is provided 'as-is', without any express or implied
//	warranty. In no event will the authors be held liable for any damages
//	arising from the use of this software.
//
//	Permission is granted to anyone to use this software for any purpose,
//	including commercial applications, and to alter it and redistribute it
//	freely, subject to the following restrictions:
//
//	1. The origin of this software must not be misrepresented; you must not
//	   claim that you wrote the original software. If you use this software
//	   in a product, an acknowledgment in the product documentation would be
//	   appreciated but is not required.
//
//	2. Altered source versions must be plainly marked as such, and must not be
//	   misrepresented as being the original software.
//
//	3. This notice may not be removed or altered from any source distribution.

import (
	"encoding/binary"
	"hash"
	"hash/adler32"
	"math/bits"
)

const (
	windowSize   = 1 << 15
	windowMask   = windowSize - 1
	shortestCopy = 4 // shorter matches become literals
	longestCopy  = 258
	minLookahead = longestCopy + 3 + 1
	maxDistance  = windowSize - minLookahead
	symbolLimit  = 1<<14 - 1 // symbols in a block

	// Level 6.
	goodLength = 8
	lazyLength = 16
	niceLength = 128
	chainLimit = 128
)

// copied is a match, or a single byte when its length is 1.
type copied struct{ from, length, at, origin int }

// deflater compresses rows into a zlib stream that comes out in parts of the
// same size. Which matches it finds depends on how the input and the room for
// the output are cut, so it takes one row at a time like the PNG writer of sharp.
type deflater struct {
	window [2*windowSize + 8]byte
	head   [1 << 16]uint16
	prev   [windowSize]uint16

	input                                    []byte
	at, lookahead, blockStart, match, filled int
	started, finished, summed                bool
	sum                                      hash.Hash32

	symbols []uint32 // distance << 8 | literal or length - 3
	codes   blockCodes

	buffer  uint64
	bits    uint
	pending []byte
	sent    int
	part    []byte
	size    int
	emit    func(part []byte)
}

func newDeflater(size int, emit func(part []byte)) *deflater {
	d := &deflater{sum: adler32.New(), size: size, part: make([]byte, 0, size), symbols: make([]uint32, 0, symbolLimit), emit: emit}
	d.codes.reset()
	return d
}

// row compresses more input.
func (d *deflater) row(data []byte) {
	d.input = data
	for {
		d.step(false)
		d.next()
		if len(d.input) == 0 {
			return
		}
	}
}

// close writes what is left.
func (d *deflater) close() {
	for !d.step(true) {
		d.next()
	}
	d.emit(d.part)
}

func (d *deflater) full() bool { return len(d.part) == d.size }

// next starts another part when the current one is full.
func (d *deflater) next() {
	if d.full() {
		d.emit(d.part)
		d.part = d.part[:0]
	}
}

// step is one call of deflate. It reports whether the stream is complete.
func (d *deflater) step(finish bool) bool {
	if d.sent < len(d.pending) {
		if d.flush(); d.full() {
			return false
		}
	}
	if !d.started {
		d.started = true
		d.pending = append(d.pending, 0x78, 0x9c)
		d.flush()
	}
	if len(d.input) != 0 || d.lookahead != 0 || finish && !d.finished {
		if !d.medium(finish) {
			return false
		}
	}
	if !finish {
		return false
	}
	if !d.summed {
		d.summed = true
		d.pending = binary.BigEndian.AppendUint32(d.pending, d.sum.Sum32())
	}
	d.flush()
	return d.sent == len(d.pending)
}

// flush moves whole bytes to the part, as far as they fit.
func (d *deflater) flush() {
	for ; d.bits >= 8; d.bits -= 8 {
		d.pending = append(d.pending, byte(d.buffer))
		d.buffer >>= 8
	}
	n := min(len(d.pending)-d.sent, d.size-len(d.part))
	d.part = append(d.part, d.pending[d.sent:d.sent+n]...)
	if d.sent += n; d.sent == len(d.pending) {
		d.pending, d.sent = d.pending[:0], 0
	}
}

// medium looks one match ahead and lets the later one grow to the left. It
// reports whether the last block is out.
func (d *deflater) medium(finish bool) bool {
	var current, next copied
	for {
		if d.lookahead < minLookahead {
			d.fill()
			if d.lookahead < minLookahead && !finish {
				return false
			}
			if d.lookahead == 0 {
				break
			}
			next.length = 0
		}
		if next.length > 0 {
			current, next.length = next, 0
		} else {
			head := 0
			if d.lookahead >= shortestCopy {
				head = d.insert(d.at)
			}
			current = d.search(head)
		}
		d.insertCopy(current)
		if d.lookahead > minLookahead && current.at+current.length < 2*windowSize-minLookahead {
			d.at = current.at + current.length
			next = d.search(d.insert(d.at))
			if next.length >= shortestCopy {
				d.shift(&current, &next)
			}
			d.at = current.at
		} else {
			next.length = 0
		}
		if d.write(current) {
			d.flushBlock(false)
			if d.full() {
				// The match that was found ahead is lost here, like in the original.
				return false
			}
		}
	}
	d.finished = true
	d.flushBlock(true)
	return !d.full()
}

// fill reads input and moves the window when it is almost full.
func (d *deflater) fill() {
	for {
		room := 2*windowSize - d.lookahead - d.at
		if d.at >= windowSize+maxDistance {
			copy(d.window[:windowSize], d.window[windowSize:2*windowSize])
			d.match = max(d.match-windowSize, 0)
			d.at -= windowSize
			d.blockStart -= windowSize
			slide(d.head[:])
			slide(d.prev[:])
			room += windowSize
		}
		if len(d.input) == 0 {
			break
		}
		n := copy(d.window[d.at+d.lookahead:][:room], d.input)
		d.sum.Write(d.input[:n])
		d.input = d.input[n:]
		if d.lookahead += n; d.lookahead >= 3 && d.at >= 1 {
			d.insert(d.at - 1)
		}
		if d.lookahead >= minLookahead || len(d.input) == 0 {
			break
		}
	}
	// Matches are compared beyond the end of the input. What was never written
	// there has to be zero.
	if end := d.at + d.lookahead; d.filled < 2*windowSize {
		if d.filled < end {
			d.filled = min(end+longestCopy, 2*windowSize)
			clear(d.window[end:d.filled])
		} else if d.filled < end+longestCopy {
			stop := min(end+longestCopy, 2*windowSize)
			clear(d.window[d.filled:stop])
			d.filled = stop
		}
	}
}

func slide(table []uint16) {
	for i, v := range table {
		if v >= windowSize {
			table[i] = v - windowSize
		} else {
			table[i] = 0
		}
	}
}

func hash4(b []byte) uint16 { return uint16(binary.LittleEndian.Uint32(b) * 2654435761 >> 16) }

// insert puts a position into its chain and returns the one before it.
func (d *deflater) insert(at int) int {
	h := hash4(d.window[at:])
	head := d.head[h]
	if int(head) != at {
		d.prev[at&windowMask] = head
		d.head[h] = uint16(at)
	}
	return int(head)
}

func (d *deflater) insertAll(at, count int) {
	for i := range max(count, 0) {
		d.insert(at + i)
	}
}

// insertCopy puts the positions inside of a match into their chains.
func (d *deflater) insertCopy(m copied) {
	if d.lookahead <= m.length+shortestCopy {
		return
	}
	at, rest := m.at+1, m.length-1
	if m.length < shortestCopy {
		if rest > 0 && at >= m.origin {
			if at+rest-1 < m.origin {
				rest = m.origin - at + 1
			}
			d.insertAll(at, rest)
		}
		return
	}
	if m.length > 16*lazyLength {
		d.insert(m.at + m.length - 1)
		return
	}
	switch {
	case at >= m.origin && at+rest-1 >= m.origin:
		d.insertAll(at, rest)
	case at >= m.origin:
		d.insertAll(at, m.origin-at+1)
	case m.origin < at+rest:
		d.insertAll(m.origin, at+rest-m.origin)
	}
}

// search finds a match for the current position in the chain that starts at head.
func (d *deflater) search(head int) copied {
	m := copied{length: 1, at: d.at, origin: d.at}
	if distance := d.at - head; distance > maxDistance || distance <= 0 || head == 0 {
		return m
	}
	length := d.longest(head)
	m.from = d.match
	if length >= shortestCopy && m.from < m.at {
		m.length = length
	}
	return m
}

func (d *deflater) longest(from int) int {
	window, at := &d.window, d.at
	limit := max(at-maxDistance, 0)
	best := 2
	start := binary.LittleEndian.Uint64(window[at:])
	// Only a longer match counts, so its last bytes are compared first.
	offset := best - 1
	end := binary.LittleEndian.Uint64(window[at+offset:])
	for chain := chainLimit; from < at; {
		var same bool
		switch {
		case best < 4:
			same = binary.LittleEndian.Uint16(window[from+offset:]) == uint16(end) && binary.LittleEndian.Uint16(window[from:]) == uint16(start)
		case best < 8:
			same = binary.LittleEndian.Uint32(window[from+offset:]) == uint32(end) && binary.LittleEndian.Uint32(window[from:]) == uint32(start)
		default:
			same = binary.LittleEndian.Uint64(window[from+offset:]) == end && binary.LittleEndian.Uint64(window[from:]) == start
		}
		if same {
			if length := 2 + common(window[at+2:], window[from+2:]); length > best {
				d.match = from
				if length > d.lookahead {
					return d.lookahead
				}
				if best = length; best >= niceLength {
					return best
				}
				switch {
				case best >= 8:
					offset = best - 7
				case best >= 4:
					offset = best - 3
				default:
					offset = best - 1
				}
				end = binary.LittleEndian.Uint64(window[at+offset:])
			}
		}
		if chain--; chain == 0 {
			break
		}
		if from = int(d.prev[from&windowMask]); from <= limit {
			break
		}
	}
	return best
}

// common is the length of the common start, 256 at most.
func common(a, b []byte) int {
	n := min(len(a), len(b), 256)
	a, b = a[:n], b[:n]
	i := 0
	for ; i+8 <= n; i += 8 {
		if x := binary.LittleEndian.Uint64(a[i:]) ^ binary.LittleEndian.Uint64(b[i:]); x != 0 {
			return i + bits.TrailingZeros64(x)>>3
		}
	}
	for ; i < n && a[i] == b[i]; i++ {
	}
	return i
}

// shift moves the start of the next match to the left when that makes the
// current one disappear.
func (d *deflater) shift(current, next *copied) {
	if current.length <= 1 || current.length > 1+next.from || current.length > 1+next.at {
		return
	}
	if d.window[next.from-current.length+1] != d.window[next.at-current.length+1] {
		return
	}
	c, n := *current, *next
	limit := max(n.at-maxDistance, 0)
	for d.window[n.from-1] == d.window[n.at-1] && c.length >= 1 && n.at > limit && n.length < 256 && n.from > 1 {
		n.at--
		n.from--
		n.length++
		c.length--
	}
	if n.at != next.at && c.length <= 1 && n.length != 2 {
		n.origin++
		*current, *next = c, n
	}
}

// write adds a match to the block and reports whether the block is full.
func (d *deflater) write(m copied) (full bool) {
	if m.length < shortestCopy {
		for _, b := range d.window[m.at:][:m.length] {
			d.codes.literals[b].count++
			d.symbols = append(d.symbols, uint32(b))
			full = full || len(d.symbols) == symbolLimit
		}
	} else {
		distance := m.at - m.from
		d.codes.literals[257+int(lengthCode[m.length-3])].count++
		d.codes.distances[codeOfDistance(distance)].count++
		d.symbols = append(d.symbols, uint32(distance)<<8|uint32(m.length-3))
		full = len(d.symbols) == symbolLimit
	}
	d.lookahead -= m.length
	d.at += m.length
	return full
}

// A code of a Huffman tree. The parent and the length share a field.
type treeCode struct{ count, bits, length uint16 }

const (
	literalCount  = 286
	distanceCount = 30
	lengthsCount  = 19
	treeNodes     = 2*literalCount + 1
)

type blockCodes struct {
	literals  [treeNodes]treeCode
	distances [2*distanceCount + 1]treeCode
	lengths   [2*lengthsCount + 1]treeCode
	// Sizes in bits of the block with its own codes and with the fixed ones.
	own, fixed int

	heap   [treeNodes]int
	depth  [treeNodes]uint8
	size   int
	sorted int
}

func (c *blockCodes) reset() {
	clear(c.literals[:])
	clear(c.distances[:])
	clear(c.lengths[:])
	c.literals[256].count = 1
	c.own, c.fixed = 0, 0
}

// The extra bits of lengths, distances and repeated code lengths, and the order in
// which code lengths are written, are those of RFC 1951.
var (
	extraLength    = [29]uint8{0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0}
	extraDistance  = [30]uint8{0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13}
	extraRepeat    = [19]uint8{16: 2, 17: 3, 18: 7}
	repeatOrder    = [19]int{16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15}
	lengthCode     [256]uint8 // by length - 3
	lengthBase     [29]int
	distanceBase   [30]int
	fixedLiterals  [288]treeCode
	fixedDistances [30]treeCode
)

func init() {
	at := 0
	for code, extra := range extraLength[:28] {
		lengthBase[code] = at
		for range 1 << extra {
			if at < 256 {
				lengthCode[at] = uint8(code)
			}
			at++
		}
	}
	lengthCode[255] = 28
	at = 0
	for code, extra := range extraDistance {
		distanceBase[code] = at
		at += 1 << extra
	}
	var counts [16]uint16
	for i := range fixedLiterals {
		n := 8
		if i >= 144 && i < 256 {
			n = 9
		} else if i >= 256 && i < 280 {
			n = 7
		}
		fixedLiterals[i].length = uint16(n)
		counts[n]++
	}
	assignBits(fixedLiterals[:], &counts)
	for i := range fixedDistances {
		fixedDistances[i] = treeCode{bits: bits.Reverse16(uint16(i)) >> 11, length: 5}
	}
	lengthBase[28] = 255
}

func codeOfDistance(distance int) int {
	if distance--; distance < 4 {
		return distance
	}
	n := bits.Len(uint(distance))
	return 2*(n-1) + distance>>(n-2)&1
}

// assignBits gives the codes of a tree their bits.
func assignBits(tree []treeCode, counts *[16]uint16) {
	var next [16]uint16
	code := uint16(0)
	for n := 1; n < 16; n++ {
		code = (code + counts[n-1]) << 1
		next[n] = code
	}
	for i := range tree {
		if n := tree[i].length; n != 0 {
			tree[i].bits = bits.Reverse16(next[n]) >> (16 - n)
			next[n]++
		}
	}
}

// down restores the order of the heap below k.
func (c *blockCodes) down(tree []treeCode, k int) {
	v := c.heap[k]
	smaller := func(a, b int) bool {
		return tree[a].count < tree[b].count || tree[a].count == tree[b].count && c.depth[a] <= c.depth[b]
	}
	for j := 2 * k; j <= c.size; j *= 2 {
		if j < c.size && smaller(c.heap[j+1], c.heap[j]) {
			j++
		}
		if smaller(v, c.heap[j]) {
			break
		}
		c.heap[k] = c.heap[j]
		k = j
	}
	c.heap[k] = v
}

// build makes the codes of a tree from the counts and returns the last code.
func (c *blockCodes) build(tree, fixed []treeCode, extra []uint8, base, elements, longest int) int {
	last := -1
	c.size, c.sorted = 0, treeNodes
	for n := range elements {
		if tree[n].length = 0; tree[n].count != 0 {
			c.size++
			c.heap[c.size], last, c.depth[n] = n, n, 0
		}
	}
	for c.size < 2 {
		node := 0
		if last < 2 {
			last++
			node = last
		}
		c.size++
		c.heap[c.size], tree[node].count, c.depth[node] = node, 1, 0
		c.own--
		if fixed != nil {
			c.fixed -= int(fixed[node].length)
		}
	}
	for n := c.size / 2; n >= 1; n-- {
		c.down(tree, n)
	}
	for node := elements; c.size >= 2; node++ {
		n := c.heap[1]
		c.heap[1] = c.heap[c.size]
		c.size--
		c.down(tree, 1)
		m := c.heap[1]
		c.heap[c.sorted-1], c.heap[c.sorted-2] = n, m
		c.sorted -= 2
		tree[node].count = tree[n].count + tree[m].count
		c.depth[node] = max(c.depth[n], c.depth[m]) + 1
		tree[n].length, tree[m].length = uint16(node), uint16(node)
		c.heap[1] = node
		c.down(tree, 1)
	}
	c.sorted--
	c.heap[c.sorted] = c.heap[1]
	counts := c.measure(tree, fixed, extra, base, last, longest)
	assignBits(tree[:last+1], &counts)
	return last
}

// measure turns the parents of a tree into lengths of codes.
func (c *blockCodes) measure(tree, fixed []treeCode, extra []uint8, base, last, longest int) (counts [16]uint16) {
	overflow := 0
	tree[c.heap[c.sorted]].length = 0
	for _, n := range c.heap[c.sorted+1:] {
		length := int(tree[tree[n].length].length) + 1
		if length > longest {
			length = longest
			overflow++
		}
		tree[n].length = uint16(length)
		if n > last {
			continue
		}
		counts[length]++
		more := 0
		if n >= base {
			more = int(extra[n-base])
		}
		c.own += int(tree[n].count) * (length + more)
		if fixed != nil {
			c.fixed += int(tree[n].count) * (int(fixed[n].length) + more)
		}
	}
	if overflow == 0 {
		return counts
	}
	for ; overflow > 0; overflow -= 2 {
		length := longest - 1
		for counts[length] == 0 {
			length--
		}
		counts[length]--
		counts[length+1] += 2
		counts[longest]--
	}
	h := treeNodes
	for length := longest; length > 0; length-- {
		for n := counts[length]; n > 0; {
			h--
			m := c.heap[h]
			if m > last {
				continue
			}
			c.own += (length - int(tree[m].length)) * int(tree[m].count)
			tree[m].length = uint16(length)
			n--
		}
	}
	return counts
}

// runs lists the lengths of the codes of a tree in their short form.
func runs(tree []treeCode, use func(code, extra, value int)) {
	previous, count := -1, 0
	for i, code := range tree {
		length, following := int(code.length), -1
		if i+1 < len(tree) {
			following = int(tree[i+1].length)
		}
		most, least := 7, 4
		if length == 0 {
			most, least = 138, 3
		} else if length == previous {
			most, least = 6, 3
		}
		if count++; count < most && length == following {
			continue
		}
		switch {
		case count < least:
			for range count {
				use(length, 0, 0)
			}
		case length != 0:
			if length != previous {
				use(length, 0, 0)
				count--
			}
			use(16, 2, count-3)
		case count <= 10:
			use(17, 3, count-3)
		default:
			use(18, 7, count-11)
		}
		previous, count = length, 0
	}
}

func (d *deflater) put(value uint64, n uint) {
	d.buffer |= value << d.bits
	if d.bits += n; d.bits >= 32 {
		d.pending = binary.LittleEndian.AppendUint32(d.pending, uint32(d.buffer))
		d.buffer >>= 32
		d.bits -= 32
	}
}

func (d *deflater) flushBlock(last bool) {
	c := &d.codes
	stored := d.at - d.blockStart
	final := uint64(0)
	if last {
		final = 1
	}
	own, fixed, lastLiteral, lastDistance, lastLength := 0, 0, 0, 0, 0
	if len(d.symbols) > 0 {
		lastLiteral = c.build(c.literals[:], fixedLiterals[:], extraLength[:], 257, literalCount, 15)
		lastDistance = c.build(c.distances[:], fixedDistances[:], extraDistance[:], 0, distanceCount, 15)
		count := func(code, _, _ int) { c.lengths[code].count++ }
		runs(c.literals[:lastLiteral+1], count)
		runs(c.distances[:lastDistance+1], count)
		c.build(c.lengths[:], nil, extraRepeat[:], 0, lengthsCount, 7)
		for lastLength = lengthsCount - 1; lastLength >= 3 && c.lengths[repeatOrder[lastLength]].length == 0; lastLength-- {
		}
		c.own += 3*(lastLength+1) + 5 + 5 + 4
		own, fixed = (c.own+3+7)>>3, (c.fixed+3+7)>>3
	}
	switch {
	case stored+4 <= min(own, fixed) && d.blockStart >= 0:
		d.put(final, 3)
		if d.bits > 0 {
			d.put(0, (8-d.bits&7)&7)
		}
		for ; d.bits > 0; d.bits -= 8 {
			d.pending = append(d.pending, byte(d.buffer))
			d.buffer >>= 8
		}
		d.pending = binary.LittleEndian.AppendUint16(d.pending, uint16(stored))
		d.pending = binary.LittleEndian.AppendUint16(d.pending, ^uint16(stored))
		d.pending = append(d.pending, d.window[d.blockStart:d.at]...)
	case fixed <= own:
		d.put(1<<1|final, 3)
		d.putSymbols(fixedLiterals[:], fixedDistances[:])
	default:
		d.put(2<<1|final, 3)
		d.put(uint64(lastLiteral-256), 5)
		d.put(uint64(lastDistance), 5)
		d.put(uint64(lastLength-3), 4)
		for _, code := range repeatOrder[:lastLength+1] {
			d.put(uint64(c.lengths[code].length), 3)
		}
		send := func(code, extra, value int) {
			d.put(uint64(c.lengths[code].bits), uint(c.lengths[code].length))
			d.put(uint64(value), uint(extra))
		}
		runs(c.literals[:lastLiteral+1], send)
		runs(c.distances[:lastDistance+1], send)
		d.putSymbols(c.literals[:], c.distances[:])
	}
	if last && d.bits&7 != 0 {
		d.put(0, 8-d.bits&7)
	}
	c.reset()
	d.symbols = d.symbols[:0]
	d.blockStart = d.at
	d.flush()
}

func (d *deflater) putSymbols(literals, distances []treeCode) {
	for _, symbol := range d.symbols {
		value, distance := int(symbol&255), int(symbol>>8)
		if distance == 0 {
			d.put(uint64(literals[value].bits), uint(literals[value].length))
			continue
		}
		code := lengthCode[value]
		length := literals[int(code)+257]
		d.put(uint64(length.bits)|uint64(value-lengthBase[code])<<length.length, uint(length.length)+uint(extraLength[code]))
		far := codeOfDistance(distance)
		d.put(uint64(distances[far].bits)|uint64(distance-1-distanceBase[far])<<distances[far].length, uint(distances[far].length)+uint(extraDistance[far]))
	}
	d.put(uint64(literals[256].bits), uint(literals[256].length))
}
