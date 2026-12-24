// Command hello is the open-source build of the example service.
package main

import (
	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/server"
)

func main() { server.Run(business.Default()) }
