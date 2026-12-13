package wayland

import "encoding/binary"

// buildEnumFormat is a SPA_PARAM_EnumFormat object offering packed 32-bit
// raw video. PipeWire selects one of the formats the stream can deliver.
func buildEnumFormat() []byte {
	props := [][]byte{
		spaProp(spaFormatMediaType, spaTypeId, u32(2)),    // video
		spaProp(spaFormatMediaSubtype, spaTypeId, u32(1)), // raw
		spaProp(spaFormatVideoFormat, spaTypeId, u32(videoFormatBGRx)),
	}
	body := make([]byte, 8)
	// SPA_TYPE_OBJECT_Format = 0x40003? Object type for format is
	// SPA_TYPE_OBJECT_Format. Use the generic format object id 0x40003
	// used by PipeWire examples (SPA_TYPE_OBJECT_Format).
	binary.LittleEndian.PutUint32(body[0:4], 0x40003)
	binary.LittleEndian.PutUint32(body[4:8], 0)
	for _, p := range props {
		body = append(body, p...)
	}
	pod := make([]byte, 8+len(body))
	binary.LittleEndian.PutUint32(pod[0:4], uint32(len(body)))
	binary.LittleEndian.PutUint32(pod[4:8], spaTypeObject)
	copy(pod[8:], body)
	return pod
}

func spaProp(key, typ uint32, body []byte) []byte {
	b := make([]byte, 16+align8(len(body)))
	binary.LittleEndian.PutUint32(b[0:4], key)
	binary.LittleEndian.PutUint32(b[8:12], uint32(len(body)))
	binary.LittleEndian.PutUint32(b[12:16], typ)
	copy(b[16:], body)
	return b
}

func u32(v uint32) []byte {
	b := make([]byte, 4)
	binary.LittleEndian.PutUint32(b, v)
	return b
}
