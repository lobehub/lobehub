package rpc

import (
	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/caller"
)

const turns = agentruntimev1connect.TurnServiceName + "/"

// Access has the services that may call a worker.
var Access = access.Table{
	access.GetAccessTable:     {access.AnyService},
	turns + "AttachTrace":     {caller.MainService},
	turns + "EstimateContext": {caller.MainService},
	turns + "GetView":         {caller.MainService},
	turns + "Purge":           {caller.MainService},
	turns + "Signal":          {caller.MainService},
	turns + "Start":           {caller.MainService},
}
