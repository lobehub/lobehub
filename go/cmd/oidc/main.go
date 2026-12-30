// Command oidc is the open-source build of LobeHub's OIDC service.
package main

import (
	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/server"
)

func main() { server.Run(business.Default()) }
