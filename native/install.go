package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type manifest struct {
	Name              string   `json:"name"`
	Description       string   `json:"description"`
	Path              string   `json:"path"`
	Type              string   `json:"type"`
	AllowedExtensions []string `json:"allowed_extensions"`
}

func manifestPath() (string, error) {
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(home(), "Library", "Application Support", "Mozilla", "NativeMessagingHosts", hostName+".json"), nil
	case "linux":
		return filepath.Join(home(), ".mozilla", "native-messaging-hosts", hostName+".json"), nil
	}
	return "", fmt.Errorf("install does not support %s yet", runtime.GOOS)
}

// stableExecutable returns the path Firefox should start. Package managers keep each version in its own
// directory (Homebrew's Cellar and Caskroom), so prefer the unversioned link that upgrades keep in place.
func stableExecutable() (string, error) {
	path, err := os.Executable()
	if err != nil {
		return "", err
	}
	for _, marker := range []string{"/Cellar/", "/Caskroom/"} {
		if prefix, _, found := strings.Cut(path, marker); found {
			link := filepath.Join(prefix, "bin", filepath.Base(path))
			if target, err := filepath.EvalSymlinks(link); err == nil {
				if resolved, err := filepath.EvalSymlinks(path); err == nil && target == resolved {
					return link, nil
				}
			}
		}
	}
	return filepath.Abs(path)
}

func readManifest(path string) (*manifest, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	var value manifest
	if json.Unmarshal(data, &value) != nil {
		return nil, true
	}
	return &value, true
}

// ours reports whether a registered path starts a Context Tree host: this binary, another copy of it,
// or the launch script written by bridge.py.
func ours(path, executable string) bool {
	return path == "" || path == executable || filepath.Base(path) == "context-tree" ||
		path == filepath.Join(rootDir(), "launch")
}

func install(stdout io.Writer) error {
	target, err := manifestPath()
	if err != nil {
		return err
	}
	executable, err := stableExecutable()
	if err != nil {
		return err
	}
	if err := privateDirectory(rootDir()); err != nil {
		return err
	}
	previous, existed := readManifest(target)
	if previous != nil && !ours(previous.Path, executable) {
		return fmt.Errorf("%s registers a different program (%s). "+
			"If it is an old Context Tree install, delete the file and run install again.", target, previous.Path)
	}
	value := manifest{hostName, "Local Context Tree socket", executable, "stdio", []string{extensionID}}
	data, _ := json.MarshalIndent(value, "", "  ")
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(target, append(data, '\n'), 0o644); err != nil {
		return err
	}
	if existed && (previous == nil || previous.Path != executable) {
		fmt.Fprintf(stdout, "Replaced an outdated registration in %s\n", target)
	}
	fmt.Fprintf(stdout, "Registered %s\n", target)
	fmt.Fprintf(stdout, "Firefox will start %s\n", executable)
	fmt.Fprintln(stdout, "Reload Context Tree in Firefox or click Connect local clients in its settings.")
	return nil
}

func doctor(stdout io.Writer) int {
	failures := 0
	report := func(level, message string) {
		if level == "FAIL" {
			failures++
		}
		fmt.Fprintf(stdout, "%-5s%s\n", level, message)
	}
	fix := "Run `context-tree install`."
	target, err := manifestPath()
	if err != nil {
		report("FAIL", err.Error())
		return exitFailure
	}
	value, exists := readManifest(target)
	switch {
	case !exists:
		report("FAIL", fmt.Sprintf("%s is missing. %s", target, fix))
	case value == nil:
		report("FAIL", fmt.Sprintf("%s is not valid JSON. Delete it, then run `context-tree install`.", target))
	default:
		before := failures
		if value.Name != hostName || value.Type != "stdio" {
			report("FAIL", fmt.Sprintf("%s must have name %q and type \"stdio\". %s", target, hostName, fix))
		}
		if !contains(value.AllowedExtensions, extensionID) {
			report("FAIL", fmt.Sprintf("%s allows %v, not %q. %s", target, value.AllowedExtensions, extensionID, fix))
		}
		if err := checkExecutable(value.Path); err != nil {
			report("FAIL", fmt.Sprintf("%s starts %s: %v. %s", target, value.Path, err, fix))
		} else if executable, err := stableExecutable(); err == nil && executable != value.Path {
			report("warn", fmt.Sprintf("%s starts %s, not this binary (%s).", target, value.Path, executable))
		}
		if failures == before {
			report("ok", fmt.Sprintf("%s starts %s for %s", target, value.Path, extensionID))
		}
	}
	pid := runningHost()
	switch {
	case pid == "":
		report("warn", "No host is running. Click Connect local clients in Context Tree settings.")
	default:
		if info, err := os.Lstat(socketPath()); err != nil || info.Mode()&os.ModeSocket == 0 {
			report("FAIL", fmt.Sprintf("A host is running (PID %s) but %s is missing. Stop it and connect again.", pid, socketPath()))
		} else {
			report("ok", fmt.Sprintf("Host is running (PID %s) and listening on %s", pid, socketPath()))
		}
	}
	if failures > 0 {
		return exitFailure
	}
	return 0
}

func checkExecutable(path string) error {
	if !filepath.IsAbs(path) {
		return errors.New("the path is not absolute")
	}
	info, err := os.Stat(path)
	if err != nil {
		return errors.New("it does not exist")
	}
	if info.IsDir() || info.Mode().Perm()&0o111 == 0 {
		return errors.New("it is not executable")
	}
	if info.Mode().Perm()&0o022 != 0 {
		return errors.New("other users can modify it")
	}
	return nil
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}
