package picture

import (
	"encoding/binary"
	"hash/crc32"
)

// idatSize is how sharp's PNG writer cuts the compressed data.
const idatSize = 8192

// writePNG writes rows of 3 or 4 bytes a pixel without a filter, like sharp
// does by default.
func writePNG(p *pixels, density uint32) []byte {
	out := make([]byte, 0, 1<<16)
	chunk := func(name string, data []byte) {
		out = binary.BigEndian.AppendUint32(out, uint32(len(data)))
		at := len(out)
		out = append(append(out, name...), data...)
		out = binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(out[at:]))
	}
	out = append(out, "\x89PNG\r\n\x1a\n"...)
	kind := byte(2)
	if p.bands == 4 {
		kind = 6
	}
	head := binary.BigEndian.AppendUint32(nil, uint32(p.width))
	chunk("IHDR", append(binary.BigEndian.AppendUint32(head, uint32(p.height)), 8, kind, 0, 0, 0))
	size := binary.BigEndian.AppendUint32(nil, density)
	chunk("pHYs", append(binary.BigEndian.AppendUint32(size, density), 1))

	data := newDeflater(idatSize, func(part []byte) { chunk("IDAT", part) })
	stride := p.width * p.bands
	row := make([]byte, 1+stride)
	for y := range p.height {
		copy(row[1:], p.data[y*stride:][:stride])
		data.row(row)
	}
	data.close()
	chunk("IEND", nil)
	return out
}
