package request

import (
	"crypto/x509"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"

	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Command holds the options that the offline commands share.
type Command struct {
	capture, ca, in, out, blobs, catalog, version, pictures string
	concurrency                                             int
	files                                                   []*os.File
}

func NewCommand(flags *flag.FlagSet) *Command {
	c := &Command{}
	flags.StringVar(&c.capture, "capture", "", "address of the capture service, for example https://127.0.0.1:8443")
	flags.StringVar(&c.ca, "ca", "", "PEM certificate that signs the capture service")
	flags.StringVar(&c.in, "in", "-", "input JSONL, - for standard input")
	flags.StringVar(&c.out, "out", "-", "output JSONL, - for standard output")
	flags.StringVar(&c.blobs, "blobs", "", "blob directory (default: blobs next to the input file)")
	flags.StringVar(&c.catalog, "catalog", "", "model catalog from scripts/export-model-catalog.mts (default: the open-source one)")
	flags.StringVar(&c.version, "lobehub-version", "", "LobeHub version for lines without a version field")
	flags.StringVar(&c.pictures, "pictures", "recorded", "images over the limits: recorded sends the bytes LobeHub sent, own encodes them here and compares")
	flags.IntVar(&c.concurrency, "concurrency", 8, "lines worked on at once")
	return c
}

// Config reads the options. Capture stays nil when no address was given.
func (c *Command) Config() (Config, error) {
	if c.pictures != "recorded" && c.pictures != "own" {
		return Config{}, errors.New("-pictures is recorded or own")
	}
	config := Config{Blobs: c.blobs, Version: c.version, Concurrency: c.concurrency, OwnPictures: c.pictures == "own"}
	if c.capture != "" {
		target, err := url.Parse(c.capture)
		if err != nil || target.Host == "" || target.Scheme != "https" && target.Scheme != "http" {
			return config, errors.New("-capture needs the http(s) address of the capture service")
		}
		config.Capture = target
	}
	if c.ca != "" {
		pem, err := os.ReadFile(c.ca)
		if err != nil {
			return config, err
		}
		config.RootCAs = x509.NewCertPool()
		if !config.RootCAs.AppendCertsFromPEM(pem) {
			return config, fmt.Errorf("%s holds no certificate", c.ca)
		}
	}
	if c.catalog != "" {
		text, err := os.ReadFile(c.catalog)
		if err != nil {
			return config, err
		}
		if config.Catalog, err = modelruntime.ParseCatalog(string(text)); err != nil {
			return config, fmt.Errorf("%s: %w", c.catalog, err)
		}
	}
	if config.Blobs == "" && c.in != "-" {
		config.Blobs = filepath.Join(filepath.Dir(c.in), "blobs")
	}
	return config, nil
}

// Open returns the files to read and write. Close them with Close.
func (c *Command) Open(stdin io.Reader, stdout io.Writer) (io.Reader, io.Writer, error) {
	if c.in != "-" {
		file, err := os.Open(c.in)
		if err != nil {
			return nil, nil, err
		}
		c.files = append(c.files, file)
		stdin = file
	}
	if c.out != "-" {
		file, err := c.Create(c.out)
		if err != nil {
			return nil, nil, err
		}
		stdout = file
	}
	return stdin, stdout, nil
}

// Create makes a file that Close closes.
func (c *Command) Create(name string) (*os.File, error) {
	file, err := os.Create(name)
	if err == nil {
		c.files = append(c.files, file)
	}
	return file, err
}

// Close reports what could not be written.
func (c *Command) Close() (err error) {
	for _, file := range c.files {
		err = errors.Join(err, file.Close())
	}
	c.files = nil
	return err
}
