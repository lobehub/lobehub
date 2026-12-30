import { currentStep, type LlmCallNote, type StepObservation } from './step';

/**
 * Follows one LLM call of the current step: created when the call starts, it records the time to
 * the first chunk, to the end of the stream and to the trace closing, plus provider, model and
 * token counts. Durations are measured from the call's start; `llm.*` sub-phases of the step are
 * filled when it closes. A no-op outside a step.
 */
export const startLlmCallObservation = (input: { model?: string; provider?: string }) => {
  const step = currentStep();
  if (!step) return undefined;

  const startedAt = performance.now();
  const note: LlmCallNote = { model: input.model, provider: input.provider };
  step.llm.push(note);
  const since = () => Math.round(performance.now() - startedAt);

  return {
    close() {
      if (note.totalMs !== undefined) return;
      note.totalMs = since();
      if (note.ttftMs !== undefined) step.addSub('llm.ttft', note.ttftMs);
      if (note.streamMs !== undefined) {
        step.addSub('llm.stream', note.streamMs);
        step.addSub('llm.finalize', note.totalMs - note.streamMs);
      }
      step.addSub('llm.total', note.totalMs);
    },
    firstChunk() {
      note.ttftMs ??= since();
    },
    result(output: {
      finishReason?: string;
      usage?: { totalInputTokens?: number; totalOutputTokens?: number };
    }) {
      note.streamMs ??= since();
      note.finishReason = output.finishReason;
      note.inputTokens = output.usage?.totalInputTokens;
      note.outputTokens = output.usage?.totalOutputTokens;
    },
  };
};

/** The current call of the step failed and is being tried again. */
export const noteLlmRetry = () => {
  const call = currentStep()?.llm.at(-1);
  if (call) call.attempts = (call.attempts ?? 1) + 1;
};

/** No client took the last attempt. The run waits for one, and then the call goes out again. */
export const noteLlmWait = () => {
  const calls = currentStep()?.llm;
  const call = calls?.at(-1);
  if (!call) return;
  if (call.attempts && call.attempts > 1) call.attempts--;
  else calls!.pop();
};

interface ToolUsage {
  byTool?: Array<{ calls?: number; name?: string; totalTimeMs?: number }>;
}

/**
 * Adds the step's tool time per tool identifier (`tool.<identifier>` sub-phases, the executor's
 * own execution time) from the state's tool usage before and after the step. Tools of one batch
 * can run concurrently, so their sum may exceed the step's wall time.
 */
export const recordStepToolUsage = (
  step: StepObservation,
  before: ToolUsage | undefined | null,
  after: ToolUsage | undefined | null,
) => {
  if (!after?.byTool) return;
  const previous = new Map((before?.byTool ?? []).map((tool) => [tool.name, tool] as const));
  for (const tool of after.byTool) {
    if (!tool.name) continue;
    const prior = previous.get(tool.name);
    const calls = (tool.calls ?? 0) - (prior?.calls ?? 0);
    if (calls <= 0) continue;
    step.addSub(`tool.${tool.name}`, (tool.totalTimeMs ?? 0) - (prior?.totalTimeMs ?? 0));
  }
};
