# lobehub

Run LobeHub in agent evaluations. The package holds a [Harbor](https://harborframework.com) agent:

```bash
uv tool install harbor --with "lobehub @ git+https://github.com/lobehub/lobehub#subdirectory=python/lobehub"

export DEEPSEEK_API_KEY=...
harbor run --path <task> --agent lobehub:Agent --model deepseek/deepseek-v4-flash
```

Nothing has to be set up beforehand. For each trial the agent starts LobeHub and a database from their
Docker images beside the task, asks the task's question, saves the trajectory (ATIF), and removes
both again.

- **MCP servers**: the ones in the task's `[[environment.mcp_servers]]` are connected to the agent. They need
  a URL; stdio servers are not supported.
- **Sandbox**: LobeHub's cloud sandbox is the task's `main` container. Commands run there and files stay
  there, where the verifier finds them.
- **Model**: `--model <provider>/<model>`, with LobeHub's own variables for the provider, such as
  `DEEPSEEK_API_KEY` and `DEEPSEEK_MODEL_LIST`, or `AWS_*` and `ENABLED_AWS_BEDROCK=1` for `bedrock`. A model that LobeHub does not know has to be described in
  `<PROVIDER>_MODEL_LIST`, or it gets no tools: `+my-model=My Model<128000:fc:reasoning>`.
- **Requirements**: Harbor's Docker environment, and a LobeHub image that has `/app/eval.cjs`.

## Options

| `--agent-kwarg`           | Default                  | Meaning                                                      |
| ------------------------- | ------------------------ | ------------------------------------------------------------ |
| `image=<image>`           | `lobehub/lobehub:latest` | The LobeHub to evaluate. `LOBEHUB_IMAGE` sets it as well.    |
| `system_prompt_path=<..>` | none                     | A file with the agent's system prompt, in the task's folder. |
| `tools=<JSON list>`       | `["lobe-cloud-sandbox"]` | LobeHub's built-in tools to switch on, by identifier.        |

`--agent-env NAME=value` sets any other variable of LobeHub, for example `DEEPSEEK_PROXY_URL`.

## Other harnesses

The image does the work, so another harness needs only Docker. `serve` needs a PostgreSQL with `pgvector` and
`pg_search` in `DATABASE_URL`, and makes up everything else that is not set.

```bash
docker run -d --name lobehub -e DATABASE_URL -e DEEPSEEK_API_KEY lobehub/lobehub /app/eval.cjs serve
until docker exec lobehub /bin/node /app/eval.cjs health; do sleep 1; done

echo '{"provider":"deepseek","model":"deepseek-v4-flash","instruction":"Hello","mcpServers":[],"tools":[]}' |
  docker exec -i lobehub /bin/node /app/eval.cjs run
docker exec lobehub /bin/node /app/eval.cjs result # status, tokens and the trajectory as JSON
```

`eval.cjs sandbox` hands the commands of the sandbox to the harness over stdio; `src/lobehub/sandbox.py` is the
other end of it.
