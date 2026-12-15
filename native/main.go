package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
)

const (
	exitFailure     = 1
	exitUsage       = 2
	exitUnavailable = 3
)

var version = "dev"

const usage = `usage: context-tree COMMAND

Context Tree native messaging host and command-line client.

commands:
  install               Register the native messaging host with Firefox
  doctor                Check the Firefox registration and running host
  pair-review           Pair this client for read-only access; approve the code in Firefox
  review                Print web tabs in the approved named contexts as JSON
  propose PLAN          Request one-time Firefox approval for an exact JSON action batch
  action-status ID      Print the receipt of a proposed action batch
  execute ID            Execute an approved action batch once and print its receipt
  mcp                   Run a stdio MCP server for AI agents
  version               Print the version

exit status:
  0    success
  1    the request failed or Firefox rejected it
  2    invalid command-line usage
  3    Firefox or the Context Tree host is not connected
`

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

// isFirefoxLaunch recognises how Firefox starts a native host: the manifest path, then the extension ID.
func isFirefoxLaunch(args []string) bool {
	return len(args) >= 1 && strings.HasSuffix(args[0], ".json") && (len(args) < 2 || args[1] == extensionID)
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if isFirefoxLaunch(args) {
		args = []string{"host"}
	}
	if len(args) == 0 {
		fmt.Fprint(stderr, usage)
		return exitUsage
	}
	code, err := dispatch(args, stdin, stdout, stderr)
	var unavailable *unavailableError
	switch {
	case errors.As(err, &unavailable):
		fmt.Fprintf(stderr, "error: %v\n", err)
		return exitUnavailable
	case err != nil:
		fmt.Fprintf(stderr, "error: %v\n", err)
		return exitFailure
	}
	return code
}

func dispatch(args []string, stdin io.Reader, stdout, stderr io.Writer) (int, error) {
	command, rest := args[0], args[1:]
	want := map[string]int{"propose": 1, "action-status": 1, "execute": 1}[command]
	if len(rest) != want && command != "call" {
		fmt.Fprint(stderr, usage)
		return exitUsage, nil
	}
	switch command {
	case "host":
		return 0, serve(stdin, stdout)
	case "install":
		return 0, install(stdout)
	case "doctor":
		return doctor(stdout), nil
	case "pair-review":
		return 0, pairReview(stdout)
	case "review":
		return review(stdout)
	case "propose":
		return 0, propose(stdout, stderr, rest[0])
	case "action-status":
		return actionCommand(stdout, stderr, "action.status", rest[0])
	case "execute":
		return actionCommand(stdout, stderr, "action.execute", rest[0])
	case "call":
		fmt.Fprintf(stdout, "{\n  \"ok\": false,\n  \"error\": %q\n}\n", readOnlyError)
		return exitFailure, nil
	case "mcp":
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		return 0, serveMCP(ctx)
	case "version", "--version":
		fmt.Fprintln(stdout, version)
		return 0, nil
	case "-h", "--help", "help":
		fmt.Fprint(stdout, usage)
		return 0, nil
	}
	fmt.Fprint(stderr, usage)
	return exitUsage, nil
}
