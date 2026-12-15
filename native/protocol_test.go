package main

import (
	"bytes"
	"errors"
	"io"
	"strings"
	"testing"
)

var secret = strings.Repeat("a", 64)

func TestValidateRequestMatchesBridgePy(t *testing.T) {
	cases := []struct {
		request string
		want    string
	}{
		{`{"v":2,"method":"review.tabs","token":"` + secret + `"}`, ""},
		{`{"v":2.0,"method":"review.pair","digest":"` + secret + `"}`, ""},
		{`{"v":2,"method":"review.focus","token":"` + secret + `","contextId":"c1","tabId":"t_1-x"}`, ""},
		{`{"v":2,"method":"action.prepare","digest":"` + secret + `","operations":[{}]}`, ""},
		{`{"v":2,"method":"action.prepare","digest":"` + secret + `","operations":[{}],"windowToken":"` + secret + `"}`, ""},
		{`{"v":2,"method":"action.execute","id":"` + strings.Repeat("b", 32) + `","token":"` + secret + `"}`, ""},
		{`{"v":1,"method":"review.tabs","token":"` + secret + `"}`, readOnlyError},
		{`{"v":"2","method":"review.tabs","token":"` + secret + `"}`, readOnlyError},
		{`{"v":2,"method":"tab.close"}`, readOnlyError},
		{`{"v":2}`, readOnlyError},
		{`{"v":2,"method":"review.tabs","token":"` + secret + `","x":1}`, "Invalid review request."},
		{`{"v":2,"method":"review.tabs","token":"A` + secret[1:] + `"}`, "Invalid review request."},
		{`{"v":2,"method":"review.focus","token":"` + secret + `","contextId":"c/1","tabId":"t"}`, "Invalid review request."},
		{`{"v":2,"method":"action.prepare","digest":"` + secret + `","operations":[]}`, "Invalid action request."},
		{`{"v":2,"method":"action.prepare","digest":"` + secret + `","operations":{}}`, "Invalid action request."},
		{`{"v":2,"method":"action.prepare","digest":"` + secret + `","operations":[` + strings.Repeat("1,", 100) + `1]}`, "Invalid action request."},
		{`{"v":2,"method":"action.prepare","digest":"` + secret + `","operations":[1],"windowToken":5}`, "Invalid action request."},
		{`{"v":2,"method":"action.status","id":"short","token":"` + secret + `"}`, "Invalid action request."},
	}
	for _, c := range cases {
		request, err := decodeObject([]byte(c.request))
		if err != nil {
			t.Fatalf("decode %s: %v", c.request, err)
		}
		got := ""
		if err := validateRequest(request); err != nil {
			got = err.Error()
		}
		if got != c.want {
			t.Errorf("%s\n got %q\nwant %q", c.request, got, c.want)
		}
	}
}

func TestNonJSONNumbersAreRejected(t *testing.T) {
	for _, value := range []string{"NaN", "Infinity", "-Infinity"} {
		if _, err := decodeObject([]byte(`{"v":2,"operations":[` + value + `]}`)); err == nil {
			t.Errorf("%s was accepted", value)
		}
	}
}

func TestFramesRoundTripAndOversizedFramesKeepTheStreamAligned(t *testing.T) {
	var stream bytes.Buffer
	stream.Write([]byte{1, 0, 16, 0})
	stream.Write(bytes.Repeat([]byte("x"), maxMessage+1))
	if err := writeFrame(&stream, []byte(`{"ok":true}`)); err != nil {
		t.Fatal(err)
	}
	if _, length, err := readFrame(&stream); !errors.Is(err, errOversized) || length != maxMessage+1 {
		t.Fatalf("got length %d, err %v", length, err)
	}
	payload, _, err := readFrame(&stream)
	if err != nil || string(payload) != `{"ok":true}` {
		t.Fatalf("got %q, %v", payload, err)
	}
	if _, _, err := readFrame(&stream); err != io.EOF {
		t.Fatalf("want EOF, got %v", err)
	}
	if err := writeFrame(io.Discard, bytes.Repeat([]byte("x"), maxMessage+1)); err == nil {
		t.Fatal("oversized write accepted")
	}
}

func TestFirefoxLaunchArgumentsSelectHostMode(t *testing.T) {
	if !isFirefoxLaunch([]string{"/x/context_tree.json", extensionID}) {
		t.Error("manifest path and extension ID")
	}
	if isFirefoxLaunch([]string{"/x/context_tree.json", "other@example.com"}) || isFirefoxLaunch([]string{"review"}) {
		t.Error("other arguments")
	}
}
