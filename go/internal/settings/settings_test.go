package settings

import (
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
)

func TestDeploymentID(t *testing.T) {
	for value, want := range map[string]string{"": "lobehub", "preview": "preview"} {
		t.Setenv("AGENT_RUNTIME_DEPLOYMENT_ID", value)
		if got := DeploymentID(); got != want {
			t.Errorf("%q gives %q", value, got)
		}
	}
	os.Unsetenv("AGENT_RUNTIME_DEPLOYMENT_ID")
	if got := DeploymentID(); got != "lobehub" {
		t.Errorf("without a setting it is %q", got)
	}
}

// A turn that LobeHub Server starts has its ID. The services find it only when
// they have the same default.
func TestLobeHubServerHasTheSameDefault(t *testing.T) {
	code, err := os.ReadFile("../../../apps/server/src/modules/GoAgentRuntime/deploymentId.ts")
	if err != nil {
		t.Fatal(err)
	}
	found := regexp.MustCompile(`DEFAULT_DEPLOYMENT_ID = '([^']*)'`).FindSubmatch(code)
	if found == nil || string(found[1]) != Deployment {
		t.Fatalf("LobeHub Server has %q, the services %q", found, Deployment)
	}
}

// The linker says nothing when the name of the variable is wrong.
func TestTheImageKnowsItsVersion(t *testing.T) {
	image, err := os.ReadFile("../../Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	flags := regexp.MustCompile(`-ldflags "([^"]*)"`).FindSubmatch(image)
	if flags == nil {
		t.Fatal("the image is built without its version")
	}
	for version, want := range map[string]string{"9.8.7-canary.6": "9.8.7-canary.6", "": UnknownVersion} {
		out, err := exec.Command("go", "run", "-ldflags", strings.ReplaceAll(string(flags[1]), "$LOBEHUB_VERSION", version), "./testdata/version").CombinedOutput()
		if err != nil || string(out) != want {
			t.Errorf("a build with version %q says %q, %v", version, out, err)
		}
	}
	if out, err := exec.Command("go", "run", "./testdata/version").CombinedOutput(); err != nil || string(out) != UnknownVersion {
		t.Errorf("a build without a version says %q, %v", out, err)
	}
}
