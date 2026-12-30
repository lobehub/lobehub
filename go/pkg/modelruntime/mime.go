package modelruntime

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// sniffType detects the media types that can reach a model, with the results
// of the file-type package. An empty result means it has no opinion.
func sniffType(b []byte) string {
	// The package compares against a buffer filled up with zeros.
	head := make([]byte, 32)
	copy(head, b)
	at := func(offset int, magic string) bool {
		if len(b) < len(head) {
			return string(head[offset:offset+len(magic)]) == magic
		}
		return len(b) >= offset+len(magic) && string(b[offset:offset+len(magic)]) == magic
	}
	switch {
	case at(0, "BM"):
		return "image/bmp"
	case at(0, "GIF"):
		return "image/gif"
	case at(0, "\xFF\xD8\xFF"):
		if at(3, "\xF7") {
			return "image/jls"
		}
		return "image/jpeg"
	case at(0, "8BPS"):
		return "image/vnd.adobe.photoshop"
	case at(0, "ID3"):
		if len(b) < 10 {
			return ""
		}
		// The tag's size has seven bits a byte. What follows it decides the type.
		size := int(b[6]&0x7F)<<21 | int(b[7]&0x7F)<<14 | int(b[8]&0x7F)<<7 | int(b[9]&0x7F)
		if 10+size > len(b) {
			return "audio/mpeg"
		}
		return sniffType(b[10+size:])
	case at(0, "PK\x03\x04"):
		return "application/zip"
	case at(0, "OggS"):
		return oggType(b)
	case at(0, "fLaC"):
		return "audio/flac"
	case at(0, "%PDF"):
		return "application/pdf"
	case at(0, "FORM"):
		return "audio/aiff"
	case at(0, "\x1A\x45\xDF\xA3"):
		if i := bytes.Index(b[:min(len(b), 4096)], []byte("\x42\x82")); i >= 0 {
			if doc := b[i:min(len(b), i+16)]; bytes.Contains(doc, []byte("webm")) {
				return "video/webm"
			} else if bytes.Contains(doc, []byte("matroska")) {
				return "video/matroska"
			}
		}
		return ""
	case at(0, "FLV\x01"):
		return "video/x-flv"
	case at(0, "<?xml "), at(0, "\xEF\xBB\xBF<?xml "):
		return "application/xml"
	case at(0, "\x89PNG\r\n\x1A\n"):
		return pngType(b)
	case at(4, "free"), at(4, "mdat"), at(4, "moov"), at(4, "wide"):
		return "video/quicktime"
	case at(4, "ftyp") && len(b) > 8 && b[8]&0x60 != 0:
		brand := make([]byte, 4)
		copy(brand, b[8:])
		return isoType(strings.TrimSpace(strings.Replace(string(brand), "\x00", " ", 1)))
	case at(0, "RIFF"):
		switch {
		case at(8, "WEBP"):
			return "image/webp"
		case at(8, "AVI"):
			return "video/vnd.avi"
		case at(8, "WAVE"):
			return "audio/wav"
		case at(8, "QLCM"):
			return "audio/qcelp"
		}
	case at(0, "II*\x00") && holdsDirectory(b, head, binary.LittleEndian),
		at(0, "MM\x00*") && holdsDirectory(b, head, binary.BigEndian):
		return "image/tiff"
	case at(0, "\xFF\x0A"), at(0, "\x00\x00\x00\x0CJXL \r\n\x87\n"):
		return "image/jxl"
	case at(0, "\x00\x00\x01\xBA") && len(b) > 4 && b[4]&0xF1 == 0x21:
		return "video/mp1s"
	case at(0, "\x00\x00\x01\xBA") && len(b) > 4 && b[4]&0xC4 == 0x44:
		return "video/mp2p"
	case at(0, "\x00\x00\x01\xBA"), at(0, "\x00\x00\x01\xB3"):
		return "video/mpeg"
	case at(0, "\x00\x00\x01\x00"), at(0, "\x00\x00\x02\x00"):
		return "image/x-icon"
	case len(b) >= 2 && b[0] == 0xFF && b[1]&0xE0 == 0xE0:
		switch {
		case b[1]&0x16 == 0x10:
			return "audio/aac"
		case b[1]&0x06 != 0:
			return "audio/mpeg"
		}
	}
	return ""
}

// holdsDirectory reports whether a TIFF's first directory is inside b. A
// truncated file is not recognized.
func holdsDirectory(b, head []byte, order binary.ByteOrder) bool {
	at := uint64(order.Uint32(head[4:]))
	size := uint64(len(b))
	if at+2 > size {
		return false
	}
	tags := uint64(order.Uint16(b[at:]))
	return tags > 512 || at+2+12*tags <= size
}

func oggType(b []byte) string {
	if len(b) < 36 {
		return ""
	}
	switch body := string(b[28:min(len(b), 36)]); {
	case strings.HasPrefix(body, "OpusHead"):
		return "audio/ogg; codecs=opus"
	case strings.HasPrefix(body, "\x80theora"), strings.HasPrefix(body, "\x01video\x00"):
		return "video/ogg"
	case strings.HasPrefix(body, "\x7FFLAC"), strings.HasPrefix(body, "Speex  "), strings.HasPrefix(body, "\x01vorbis"):
		return "audio/ogg"
	}
	return "application/ogg"
}

// pngType separates an animated PNG by its acTL chunk. A truncated file is a PNG.
func pngType(b []byte) string {
	sawHeader := false
	if len(b) < 16 {
		return ""
	}
	for at := 8; at == 8 || at+8 < len(b); {
		length := int64(int32(binary.BigEndian.Uint32(b[at:])))
		kind := string(b[at+4 : at+8])
		switch {
		case length < 0, kind == "IHDR" && length != 13:
			return ""
		case kind == "IDAT":
			return "image/png"
		case kind == "acTL":
			return "image/apng"
		case kind == "IHDR":
			sawHeader = true
		case !sawHeader && kind != "CgBI":
			return ""
		}
		if int64(at)+8+length+4 > int64(len(b)) {
			break
		}
		at += 8 + int(length) + 4
	}
	return "image/png"
}

func isoType(brand string) string {
	switch brand {
	case "avif", "avis":
		return "image/avif"
	case "mif1":
		return "image/heif"
	case "msf1":
		return "image/heif-sequence"
	case "heic", "heix":
		return "image/heic"
	case "hevc", "hevx":
		return "image/heic-sequence"
	case "qt":
		return "video/quicktime"
	case "M4V", "M4VH", "M4VP":
		return "video/x-m4v"
	case "M4B", "F4A", "F4B":
		return "audio/mp4"
	case "M4A":
		return "audio/x-m4a"
	case "crx":
		return "image/x-canon-cr3"
	}
	if strings.HasPrefix(brand, "3g2") {
		return "video/3gpp2"
	}
	if strings.HasPrefix(brand, "3g") {
		return "video/3gpp"
	}
	return "video/mp4"
}

func normalizeType(mime string) string {
	mime, _, _ = strings.Cut(mime, ";")
	return strings.ToLower(js.Trim(mime))
}

// FileType is resolveMimeTypeFromBytes: what a file is, whatever its server said.
func FileType(declared string, b []byte) string {
	if sniffed := normalizeType(sniffType(b)); sniffed != "" {
		return sniffed
	}
	if declared = normalizeType(declared); declared != "" {
		return declared
	}
	return "application/octet-stream"
}

func imageType(mime string) string {
	mime = normalizeType(mime)
	if !strings.HasPrefix(mime, "image/") {
		return ""
	}
	if mime == "image/jpg" {
		return "image/jpeg"
	}
	return mime
}

// base64Head is the first 64 characters, white space aside.
func base64Head(data string) string {
	var head []byte
	for i := 0; i < len(data) && len(head) < 64; i++ {
		if !js.IsSpace(rune(data[i])) {
			head = append(head, data[i])
		}
	}
	return string(head)
}

// decodeBase64 is Buffer.from(text, "base64"): it skips what is not in the
// alphabet and never fails.
func decodeBase64(text string) []byte {
	if decoded, err := base64.StdEncoding.DecodeString(text); err == nil {
		return decoded
	}
	text, _, _ = strings.Cut(text, "=")
	text = strings.Map(func(r rune) rune {
		switch {
		case r == '-':
			return '+'
		case r == '_':
			return '/'
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '+', r == '/':
			return r
		}
		return -1
	}, text)
	if len(text)%4 == 1 {
		text = text[:len(text)-1]
	}
	decoded, _ := base64.RawStdEncoding.DecodeString(text)
	return decoded
}

// resolveBase64ImageType is resolveImageMimeTypeFromBase64: it looks at the
// first 64 characters only, then trusts the declared type.
func resolveBase64ImageType(declared, data string) string {
	text := base64Head(data)
	if len(text)%4 == 0 {
		text = strings.TrimSuffix(strings.TrimSuffix(text, "="), "=")
	}
	if decoded, err := base64.RawStdEncoding.DecodeString(text); err == nil {
		if sniffed := imageType(sniffType(decoded)); sniffed != "" {
			return sniffed
		}
	}
	return imageType(declared)
}
