package wayland

import (
	"encoding/binary"
	"errors"
	"fmt"
	"image"
)

// Pixel formats the capture path accepts. Values match spa/param/video/raw.h.
const (
	videoFormatRGBx = 7
	videoFormatBGRx = 8
	videoFormatxRGB = 9
	videoFormatxBGR = 10
	videoFormatRGBA = 11
	videoFormatBGRA = 12
	videoFormatARGB = 13
	videoFormatABGR = 14
)

var errBadFrame = errors.New("wayland capture frame is not a usable raw buffer")

// copyRawFrame copies a PipeWire raw video buffer into BGRX pixels, which is
// the layout the existing Linux encoder already consumes (BGRAProvider).
func copyRawFrame(src []byte, width, height, stride int, format uint32) (*image.RGBA, error) {
	if width <= 0 || height <= 0 || width > 16384 || height > 16384 {
		return nil, fmt.Errorf("%w: size %dx%d", errBadFrame, width, height)
	}
	if stride == 0 {
		stride = width * 4
	}
	if stride < width*4 {
		return nil, fmt.Errorf("%w: stride %d for width %d", errBadFrame, stride, width)
	}
	need := stride * height
	if len(src) < need {
		return nil, fmt.Errorf("%w: buffer %d bytes, need %d", errBadFrame, len(src), need)
	}
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		row := src[y*stride : y*stride+width*4]
		dst := img.Pix[y*img.Stride : y*img.Stride+width*4]
		switch format {
		case videoFormatBGRx, videoFormatBGRA:
			copy(dst, row)
		case videoFormatRGBx, videoFormatRGBA:
			swapRB(dst, row)
		case videoFormatxBGR, videoFormatABGR:
			shiftLeft(dst, row)
		case videoFormatxRGB, videoFormatARGB:
			shiftLeftSwap(dst, row)
		default:
			return nil, fmt.Errorf("%w: video format %d", errBadFrame, format)
		}
	}
	return img, nil
}

func swapRB(dst, src []byte) {
	for i := 0; i+3 < len(src); i += 4 {
		dst[i], dst[i+1], dst[i+2], dst[i+3] = src[i+2], src[i+1], src[i], src[i+3]
	}
}

func shiftLeft(dst, src []byte) {
	for i := 0; i+3 < len(src); i += 4 {
		dst[i], dst[i+1], dst[i+2], dst[i+3] = src[i+1], src[i+2], src[i+3], src[i]
	}
}

func shiftLeftSwap(dst, src []byte) {
	for i := 0; i+3 < len(src); i += 4 {
		dst[i], dst[i+1], dst[i+2], dst[i+3] = src[i+3], src[i+2], src[i+1], src[i]
	}
}

// spa object parsing, little-endian, used to read the negotiated video format.
const (
	spaTypeInt    = 4
	spaTypeId     = 3
	spaTypeObject = 15
	spaTypeChoice = 19

	spaFormatMediaType    = 1
	spaFormatMediaSubtype = 2
	spaFormatVideoFormat  = 0x20001 // SPA_FORMAT_VIDEO_format
	spaFormatVideoSize    = 0x20003 // SPA_FORMAT_VIDEO_size
)

type videoParams struct {
	format uint32
	width  int
	height int
}

func parseVideoParams(pod []byte) (videoParams, error) {
	var out videoParams
	if len(pod) < 16 {
		return out, errBadFrame
	}
	bodySize := int(binary.LittleEndian.Uint32(pod[0:4]))
	typ := binary.LittleEndian.Uint32(pod[4:8])
	if typ != spaTypeObject || bodySize < 8 || 8+bodySize > len(pod) {
		return out, errBadFrame
	}
	body := pod[8 : 8+bodySize]
	// object body: type, id, then properties
	off := 8
	for off+16 <= len(body) {
		key := binary.LittleEndian.Uint32(body[off : off+4])
		// flags at off+4
		childSize := int(binary.LittleEndian.Uint32(body[off+8 : off+12]))
		childType := binary.LittleEndian.Uint32(body[off+12 : off+16])
		childStart := off + 16
		if childSize < 0 || childStart+childSize > len(body) {
			return out, errBadFrame
		}
		child := body[childStart : childStart+childSize]
		switch key {
		case spaFormatVideoFormat:
			if v, ok := spaUint(childType, child); ok {
				out.format = v
			}
		case spaFormatVideoSize:
			if w, h, ok := spaRect(childType, child); ok {
				out.width, out.height = w, h
			}
		}
		off = childStart + align8(childSize)
	}
	if out.format == 0 || out.width <= 0 || out.height <= 0 {
		return out, errBadFrame
	}
	return out, nil
}

func spaUint(typ uint32, body []byte) (uint32, bool) {
	switch typ {
	case spaTypeId, spaTypeInt:
		if len(body) < 4 {
			return 0, false
		}
		return binary.LittleEndian.Uint32(body[:4]), true
	case spaTypeChoice:
		// choice: type, flags, then child pods; first child is the default
		if len(body) < 8+8 {
			return 0, false
		}
		childType := binary.LittleEndian.Uint32(body[12:16])
		return spaUint(childType, body[16:])
	default:
		return 0, false
	}
}

func spaRect(typ uint32, body []byte) (int, int, bool) {
	if typ == spaTypeChoice {
		if len(body) < 24 {
			return 0, 0, false
		}
		return spaRect(binary.LittleEndian.Uint32(body[12:16]), body[16:])
	}
	// rectangle is two uint32s
	if len(body) < 8 {
		return 0, 0, false
	}
	return int(binary.LittleEndian.Uint32(body[0:4])), int(binary.LittleEndian.Uint32(body[4:8])), true
}

func align8(n int) int { return (n + 7) &^ 7 }
