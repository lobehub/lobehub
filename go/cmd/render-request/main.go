// Command render-request replays recorded model calls and sends the requests
// it builds to a capture service, to compare them with the ones LobeHub's
// TypeScript runtime builds. It connects to no other host.
//
// Exit codes: 0 every call was sent or is one LobeHub also refuses, 1 a call
// failed or its route is not supported yet, 2 some calls lack inputs.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/lobehub/lobehub/go/internal/parity/request"
)

func main() { os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("render-request", flag.ContinueOnError)
	flags.SetOutput(stderr)
	command := request.NewCommand(flags)
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 1
	}
	fail := func(err error) int {
		fmt.Fprintln(stderr, "render-request:", errors.Join(err, command.Close()))
		return 1
	}
	config, err := command.Config()
	if err != nil {
		return fail(err)
	}
	if config.Capture == nil {
		return fail(errors.New("-capture is required"))
	}
	in, out, err := command.Open(stdin, stdout)
	if err != nil {
		return fail(err)
	}
	counts, err := request.Run(context.Background(), config, in, out)
	if err = errors.Join(err, command.Close()); err != nil {
		return fail(err)
	}
	for _, status := range []string{request.Sent, request.Refused, request.Missing, request.Unsupported, request.Failed} {
		fmt.Fprintf(stderr, "%s %d  ", status, counts[status])
	}
	fmt.Fprintln(stderr)
	switch {
	case counts[request.Failed]+counts[request.Unsupported] > 0:
		return 1
	case counts[request.Missing] > 0:
		return 2
	}
	return 0
}
