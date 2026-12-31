// Package settings holds what the worker, the gateway and the watchdog have to
// agree on with LobeHub Server.
package settings

import (
	"cmp"
	"os"
)

// Deployment is the ID of a deployment that sets none. LobeHub Server has the
// same default, in modules/GoAgentRuntime/deploymentId.ts. It is stored with every
// turn, so it can never change.
const Deployment = "lobehub"

// DeploymentID is only set where several deployments share a Redis or a
// database.
func DeploymentID() string { return cmp.Or(os.Getenv("AGENT_RUNTIME_DEPLOYMENT_ID"), Deployment) }

// UnknownVersion is what a build says that was not told its version.
const UnknownVersion = "0.0.0-unknown"

// version is that of the package.json of this commit. The build sets it.
var version string

// Version is that of LobeHub Server. Providers see it.
func Version() string { return cmp.Or(version, UnknownVersion) }
