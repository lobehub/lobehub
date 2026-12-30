import os
import tempfile
import unittest
from pathlib import Path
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


if __name__ == "__main__":
    unittest.main()
