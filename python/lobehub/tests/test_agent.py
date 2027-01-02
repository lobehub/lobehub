import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from lobehub import Agent


def forwarded(model: str, machine: dict[str, str], **kwargs) -> dict[str, str]:
    with tempfile.TemporaryDirectory() as logs, patch.dict(os.environ, machine, clear=True):
        return Agent(logs_dir=Path(logs), model_name=model, **kwargs).lobehub_env()


class ProviderVariables(unittest.TestCase):
    def test_only_the_provider_of_the_model(self):
        machine = {"DEEPSEEK_API_KEY": "a", "DEEPSEEK_MODEL_LIST": "", "OPENAI_API_KEY": "b", "AWS_REGION": "c"}
        self.assertEqual(forwarded("deepseek/m", machine), {"DEEPSEEK_API_KEY": "a"})

    def test_providers_whose_variables_do_not_start_with_their_id(self):
        cases = {
            "bedrock": {
                "AWS_ACCESS_KEY_ID": "a",
                "AWS_BEDROCK_MODEL_LIST": "b",
                "AWS_REGION": "c",
                "AWS_SECRET_ACCESS_KEY": "d",
                "ENABLED_AWS_BEDROCK": "1",
            },
            "giteeai": {"GITEE_AI_API_KEY": "a", "GITEEAI_PROXY_URL": "b"},
            "ollamacloud": {"OLLAMA_CLOUD_API_KEY": "a"},
            "tencentcloud": {"TENCENT_CLOUD_API_KEY": "a"},
        }
        for provider, variables in cases.items():
            with self.subTest(provider):
                self.assertEqual(forwarded(f"{provider}/m", {**variables, "OPENAI_API_KEY": "x"}), variables)

    def test_agent_env_wins(self):
        env = forwarded("deepseek/m", {"DEEPSEEK_API_KEY": "a"}, extra_env={"DEEPSEEK_API_KEY": "b"})
        self.assertEqual(env, {"DEEPSEEK_API_KEY": "b"})


class LocalSystemSwitch(unittest.TestCase):
    def test_switches_the_server_only_when_it_is_used(self):
        self.assertEqual(forwarded("deepseek/m", {}), {})
        self.assertEqual(forwarded("deepseek/m", {}, tools=["lobe-local-system"]), {"EVAL_LOCAL_SYSTEM": "1"})

    def test_refuses_both_places_at_once(self):
        with self.assertRaises(ValueError):
            forwarded("deepseek/m", {}, tools=["lobe-local-system", "lobe-cloud-sandbox"])


class Request(unittest.TestCase):
    def request(self, **options) -> dict:
        with tempfile.TemporaryDirectory() as task:
            (Path(task) / "account.json").write_text('{"files": {}}')
            environment = SimpleNamespace(environment_dir=Path(task) / "environment")
            return Agent(logs_dir=Path(task) / "logs", model_name="deepseek/m", **options).request("Hi", environment)

    def test_leaves_out_what_was_not_given(self):
        request = self.request()
        self.assertNotIn(None, request.values())
        self.assertEqual(request["tools"], ["lobe-cloud-sandbox"])

    def test_passes_on_what_was_given(self):
        request = self.request(
            account_path="account.json",
            max_steps=60,
            search_mode="off",
            system_prompt="Be concise.",
            title="Mail",
            tool_mode="custom",
        )
        self.assertEqual(
            (
                request["account"],
                request["maxSteps"],
                request["searchMode"],
                request["systemPrompt"],
                request["title"],
                request["toolMode"],
            ),
            ({"files": {}}, 60, "off", "Be concise.", "Mail", "custom"),
        )

    def test_resolves_relative_and_absolute_system_prompt_paths_and_composes_inline(self):
        with tempfile.TemporaryDirectory() as task, tempfile.TemporaryDirectory() as outside:
            (Path(task) / "prompt.md").write_text("Task prompt\n")
            shared = Path(outside) / "shared.md"
            shared.write_text("Shared prompt\n")
            environment = SimpleNamespace(environment_dir=Path(task) / "environment")
            logs = Path(task) / "logs"

            rel = Agent(logs_dir=logs, model_name="deepseek/m", system_prompt_path="prompt.md").request("Hi", environment)
            self.assertEqual(rel["systemPrompt"], "Task prompt\n")

            abs_req = Agent(logs_dir=logs, model_name="deepseek/m", system_prompt_path=str(shared)).request("Hi", environment)
            self.assertEqual(abs_req["systemPrompt"], "Shared prompt\n")

            both = Agent(
                logs_dir=logs,
                model_name="deepseek/m",
                system_prompt="Extra rule.",
                system_prompt_path="prompt.md",
            ).request("Hi", environment)
            self.assertEqual(both["systemPrompt"], "Task prompt\n\nExtra rule.")

    def test_rejects_unknown_tool_mode_or_search_mode(self):
        with self.assertRaises(ValueError):
            self.request(tool_mode="minimal")
        with self.assertRaises(ValueError):
            self.request(search_mode="never")


if __name__ == "__main__":
    unittest.main()
