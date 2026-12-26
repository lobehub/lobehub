package contextengine

import (
	_ "embed"
	"encoding/json"
)

//go:embed texts.json
var textsJSON []byte

// texts are LobeHub's long fixed prompts. loop/scripts/export-context-texts.mts
// writes the file.
var texts = func() (t struct {
	GroupContext        string   `json:"groupContext"`
	InlineVisuals       string   `json:"inlineVisuals"`
	NoReplyReasons      []string `json:"noReplyReasons"`
	Providers           []string `json:"providers"`
	SandboxSessionFiles string   `json:"sandbox_session_files"`
	SandboxWorkspace    string   `json:"sandbox_workspace"`
	ShellSyntax         string   `json:"shellSyntax"`
}) {
	if err := json.Unmarshal(textsJSON, &t); err != nil {
		panic(err)
	}
	return t
}()
