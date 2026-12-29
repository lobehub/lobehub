// Package picture makes images fit the limits of a provider like the
// TypeScript runtime does with sharp.
//
// It gives the numbers of the libraries inside sharp 0.34.5, so that a PNG
// becomes the same bytes as on x86-64. That holds for every type, bit depth and
// interlaced files. Not the same are images of 16 bits or of gray that have a
// color profile, and profiles with tables: profile.go ignores those. This is
// known and stays. For 16 bits the colors differ by 1/255 at most. One of about
// 41,000 runs had such a picture.
//
// Not all of its code has the same origin.
//
// Translated from C, or based on it, under the licenses in NOTICE:
//
//   - deflate.go, from zlib-ng 2.2.5
//   - webp.go, the scaling, the chroma and the colors, from libwebp 1.6.0
//   - profile.go, the conversion of colors, from Little CMS 2.17
//   - jpeg.go, and in load.go the rows and the colors of a JPEG, in part from
//     mozjpeg, a fork of libjpeg-turbo
//
// Written anew for the behavior of a library, after reading its source but
// without copying it:
//
//   - resample.go does what libvips 8.17.3 does when it makes an image smaller.
//     The same numbers need the same arithmetic, which is why these are alike: the
//     places of the samples, 64 phases, weights of 12 bits, the means of whole
//     samples, the factors of the alpha channel, and how each step rounds.
//   - Also like libvips: the alpha channel and the size of an animated WebP, the
//     density in a PNG (exif.go), and an image without its alpha channel.
//   - png.go cuts the data like libspng 0.7.4, and pngread.go takes and refuses the
//     same files. Only the behavior was compared, with loop/scripts/record-pngs.mts.
//   - The size in which a file is read, and the size of the result, follow sharp.
//
// The tables for quality 50, the order of coefficients and the way to limit
// codes to 16 bits are those of the JPEG standard (ITU-T T.81), and the tables
// of lengths and distances those of RFC 1951. Go's decoders and those of
// golang.org/x/image read the other files, and github.com/gen2brain/webp, which is
// libwebp, writes WebP. github.com/gen2brain/avif, which is libavif and dav1d in
// WebAssembly, reads AVIF. Its colors are now and then one or two apart from those
// of sharp, and more below an alpha channel that hides nearly all.
package picture
