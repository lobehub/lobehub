export type RuntimeAdditionalContextValue =
  | boolean
  | null
  | number
  | string
  | readonly RuntimeAdditionalContextValue[]
  | RuntimeAdditionalContextObject;

export interface RuntimeAdditionalContextObject {
  readonly [key: string]: RuntimeAdditionalContextValue;
}

export interface RuntimeAdditionalContextSection {
  readonly format: 'compact_json' | 'json' | 'text';
  readonly tag: string;
  readonly value: RuntimeAdditionalContextValue;
}

export interface RuntimeAdditionalContextFragment {
  readonly content:
    | {
        readonly sections: readonly RuntimeAdditionalContextSection[];
        readonly type: 'sections';
      }
    | {
        readonly text: string;
        readonly type: 'text';
      };
  readonly placement: 'stable_prefix' | 'virtual_tail';
  /**
   * How a `virtual_tail` fragment reaches the model. `message` (default)
   * appends it to a synthetic last user message; `tool_result` renders it as
   * the result of a synthetic call to a function named after `wrapper.tag`, so
   * environment state reads as machine-provided rather than something the user
   * said. `stable_prefix` fragments are always messages.
   */
  readonly presentation?: 'message' | 'tool_result';
  readonly wrapper: {
    readonly attributes?: Readonly<Record<string, string>>;
    readonly tag: string;
  };
}
