package wayland

import (
	"encoding/binary"
	"testing"
)

func TestCopyRawFrameBGRx(t *testing.T) {
	src := []byte{
		1, 2, 3, 0, 4, 5, 6, 0,
		7, 8, 9, 0, 10, 11, 12, 0,
	}
	img, err := copyRawFrame(src, 2, 2, 8, videoFormatBGRx)
	if err != nil {
		t.Fatal(err)
	}
	if img.Bounds().Dx() != 2 || img.Pix[0] != 1 || img.Pix[2] != 3 || img.Pix[4] != 4 {
		t.Fatalf("unexpected pixels %v", img.Pix)
	}
}

func TestCopyRawFrameRejectsShortBuffer(t *testing.T) {
	if _, err := copyRawFrame([]byte{1, 2, 3}, 2, 2, 8, videoFormatBGRx); err == nil {
		t.Fatal("short buffer must fail")
	}
}

func TestCopyRawFrameRGBSwap(t *testing.T) {
	src := []byte{10, 20, 30, 255}
	img, err := copyRawFrame(src, 1, 1, 4, videoFormatRGBx)
	if err != nil {
		t.Fatal(err)
	}
	if img.Pix[0] != 30 || img.Pix[1] != 20 || img.Pix[2] != 10 {
		t.Fatalf("RGBx not swapped to BGRX: %v", img.Pix)
	}
}

func TestParseVideoParams(t *testing.T) {
	pod := enumFormatPod(videoFormatBGRx, 1280, 720)
	got, err := parseVideoParams(pod)
	if err != nil {
		t.Fatal(err)
	}
	if got.format != videoFormatBGRx || got.width != 1280 || got.height != 720 {
		t.Fatalf("got %+v", got)
	}
}

// enumFormatPod builds the object shape parseVideoParams reads. It is not a
// full SPA encoder; it only has to match the parser.
func enumFormatPod(format uint32, w, h int) []byte {
	prop := func(key, typ uint32, body []byte) []byte {
		b := make([]byte, 16+align8(len(body)))
		binary.LittleEndian.PutUint32(b[0:4], key)
		binary.LittleEndian.PutUint32(b[8:12], uint32(len(body)))
		binary.LittleEndian.PutUint32(b[12:16], typ)
		copy(b[16:], body)
		return b
	}
	id := make([]byte, 4)
	binary.LittleEndian.PutUint32(id, format)
	rect := make([]byte, 8)
	binary.LittleEndian.PutUint32(rect[0:4], uint32(w))
	binary.LittleEndian.PutUint32(rect[4:8], uint32(h))
	body := append([]byte{0, 0, 0, 0, 0, 0, 0, 0}, prop(spaFormatVideoFormat, spaTypeId, id)...)
	body = append(body, prop(spaFormatVideoSize, 10, rect)...) // SPA_TYPE_Rectangle
	pod := make([]byte, 8+len(body))
	binary.LittleEndian.PutUint32(pod[0:4], uint32(len(body)))
	binary.LittleEndian.PutUint32(pod[4:8], spaTypeObject)
	copy(pod[8:], body)
	return pod
}
