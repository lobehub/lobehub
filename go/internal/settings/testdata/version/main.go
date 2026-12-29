// Command version is built with the flags of the image.
package main

import (
	"fmt"

	"github.com/lobehub/lobehub/go/internal/settings"
)

func main() { fmt.Print(settings.Version()) }
