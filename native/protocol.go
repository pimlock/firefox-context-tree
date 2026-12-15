package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"time"
)

const (
	extensionID    = "context-tree@pimlock.github.io"
	hostName       = "context_tree"
	reviewProtocol = 2
	maxMessage     = 1024 * 1024
	timeout        = 30 * time.Second
	readOnlyError  = "The socket accepts paired read-only requests and supported action requests only."
)

var (
	hexSecret = regexp.MustCompile(`^[0-9a-f]{64}$`)
	stableID  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	requestID = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

var errOversized = errors.New("oversized Firefox message")

// Firefox frames native messages with a 32-bit length in native byte order; every supported target is little-endian.
func writeFrame(w io.Writer, payload []byte) error {
	if len(payload) > maxMessage {
		return errors.New("Message exceeds the Firefox message limit")
	}
	buf := make([]byte, 4+len(payload))
	binary.LittleEndian.PutUint32(buf, uint32(len(payload)))
	copy(buf[4:], payload)
	_, err := w.Write(buf)
	return err
}

// readFrame returns io.EOF at a clean end of stream, and errOversized after draining a frame above 1 MB.
func readFrame(r io.Reader) ([]byte, int, error) {
	var header [4]byte
	n, err := io.ReadFull(r, header[:])
	if n == 0 && (err == io.EOF || err == io.ErrUnexpectedEOF) {
		return nil, 0, io.EOF
	}
	if err != nil {
		return nil, 0, errors.New("Incomplete Firefox message header")
	}
	length := int(binary.LittleEndian.Uint32(header[:]))
	if length == 0 {
		return nil, 0, errors.New("Invalid Firefox message length")
	}
	if length > maxMessage {
		if _, err := io.CopyN(io.Discard, r, int64(length)); err != nil {
			return nil, length, errors.New("Incomplete Firefox message")
		}
		return nil, length, errOversized
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return nil, length, errors.New("Incomplete Firefox message")
	}
	return payload, length, nil
}

// readLine reads one newline-terminated JSON value of at most 1 MB.
func readLine(r *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		chunk, err := r.ReadSlice('\n')
		line = append(line, chunk...)
		if len(line) > maxMessage {
			return nil, errors.New("Expected one JSON line of at most 1 MB")
		}
		if err == nil {
			return line, nil
		}
		if err != bufio.ErrBufferFull {
			if len(line) == 0 {
				return nil, errHostClosed
			}
			return nil, errors.New("Expected one JSON line of at most 1 MB")
		}
	}
}

var errHostClosed = &unavailableError{"The connection closed before a reply was received."}

type object = map[string]json.RawMessage

func decodeObject(data []byte) (object, error) {
	var value object
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil || value == nil {
		return nil, err
	}
	return value, nil
}

func stringField(request object, key string) (string, bool) {
	raw, ok := request[key]
	if !ok {
		return "", false
	}
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	return value, true
}

func hasExactly(request object, keys ...string) bool {
	if len(request) != len(keys) {
		return false
	}
	for _, key := range keys {
		if _, ok := request[key]; !ok {
			return false
		}
	}
	return true
}

func isVersion(raw json.RawMessage) bool {
	var number json.Number
	// json.Number also accepts a quoted string such as "2"; bridge.py compares numbers only.
	if len(raw) == 0 || raw[0] == '"' || json.Unmarshal(raw, &number) != nil {
		return false
	}
	value, err := number.Float64()
	return err == nil && value == reviewProtocol
}

// validateRequest mirrors bridge.py: the host forwards only the review and action methods, with exact fields.
func validateRequest(request object) error {
	if request == nil || !isVersion(request["v"]) {
		return errors.New(readOnlyError)
	}
	method, ok := stringField(request, "method")
	if !ok {
		return errors.New(readOnlyError)
	}
	invalidAction := errors.New("Invalid action request.")
	invalidReview := errors.New("Invalid review request.")
	switch method {
	case "action.prepare":
		for key := range request {
			switch key {
			case "v", "method", "digest", "operations", "windowToken":
			default:
				return invalidAction
			}
		}
		digest, ok := stringField(request, "digest")
		if !ok || !hexSecret.MatchString(digest) {
			return invalidAction
		}
		var operations []json.RawMessage
		if raw, ok := request["operations"]; !ok || json.Unmarshal(raw, &operations) != nil || operations == nil ||
			len(operations) < 1 || len(operations) > 100 {
			return invalidAction
		}
		if _, present := request["windowToken"]; present {
			token, ok := stringField(request, "windowToken")
			if !ok || !hexSecret.MatchString(token) {
				return invalidAction
			}
		}
		return nil
	case "action.status", "action.execute":
		id, idOK := stringField(request, "id")
		token, tokenOK := stringField(request, "token")
		if !hasExactly(request, "v", "method", "id", "token") || !idOK || !requestID.MatchString(id) ||
			!tokenOK || !hexSecret.MatchString(token) {
			return invalidAction
		}
		return nil
	case "review.focus":
		token, tokenOK := stringField(request, "token")
		context, contextOK := stringField(request, "contextId")
		tab, tabOK := stringField(request, "tabId")
		if !hasExactly(request, "v", "method", "token", "contextId", "tabId") || !tokenOK ||
			!hexSecret.MatchString(token) || !contextOK || !stableID.MatchString(context) || !tabOK ||
			!stableID.MatchString(tab) {
			return invalidReview
		}
		return nil
	case "review.pair", "review.tabs":
		field := "token"
		if method == "review.pair" {
			field = "digest"
		}
		value, ok := stringField(request, field)
		if !hasExactly(request, "v", "method", field) || !ok || !hexSecret.MatchString(value) {
			return invalidReview
		}
		return nil
	}
	return errors.New(readOnlyError)
}

func compact(data []byte) ([]byte, error) {
	var out bytes.Buffer
	if err := json.Compact(&out, data); err != nil {
		return nil, fmt.Errorf("invalid JSON: %w", err)
	}
	return out.Bytes(), nil
}
