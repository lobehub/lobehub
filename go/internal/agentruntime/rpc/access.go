package service

import (
	"github.com/lobehub/lobehub/go/access"
	"github.com/lobehub/lobehub/go/caller"
	"github.com/lobehub/lobehub/go/gen/lobehub/loop/v1/loopv1connect"
)

const turns = loopv1connect.TurnServiceName + "/"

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
