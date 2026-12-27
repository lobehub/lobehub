const SYSTEM_PROMPT_HEADER = `Use Web Browsing to search the internet and crawl webpages for up-to-date answers.

`;

interface SystemPromptRule {
  imageSearchOnly?: boolean;
  text: string;
}

const SYSTEM_PROMPT_RULES: readonly SystemPromptRule[] = [
  {
    text: '- Default to plain queries and let search choose engines automatically unless asked; set `searchTimeRange` only for time-sensitive queries. Optional modifiers: `:lang`, `site:domain.com`.',
  },
  {
    imageSearchOnly: true,
    text: '- For an image the user uploaded, prefer its `image.ref` from `<files_info>` in image-to-image search instead of copying a long signed URL or constructing base64. To chain an image-to-image search from an image found earlier, pass its `imgSrc` as `image.url`.',
  },
  {
    imageSearchOnly: true,
    text: "- In image results, `title` is the source page title, `imageAlt` is the image's own alt description, `content` is the result summary, `imgSrc` is the display image URL, and `url` is the source page. When the user asks for images, pick a few high-quality results that fit the request by their title, `imageAlt`, and summary, then present them visually with an available image-presentation option (prefer an inline a2ui ImageGrid with url set to imgSrc and href set to url when <inline_visuals> is in context, or another suitable visual tool, falling back to Markdown ![](imgSrc) using imgSrc verbatim with url credited); do not answer with only a list of web links, and you do not need to view every image. When the summary is not enough to judge visual details (such as color, background, composition, or style) or candidates are hard to choose between, use `fetchSingleImage` to view one image or `fetchMultiImage` to view up to 12 candidates and compare them, confirming they match the user's intent before showing them. Do not pass an image direct link to `crawlSinglePage` or `crawlMultiPages`.",
  },
  {
    imageSearchOnly: true,
    text: '- Use `imgSrc` and `thumbnail` exactly as returned: do not modify URL parameters or suffixes. Some providers return temporary cached links (for example, DeepSeek links expire in about 7 days), while others link directly to origin hosts; never promise permanent availability, and search again if an image fails to load.',
  },
  {
    imageSearchOnly: true,
    text: '- Image-search availability depends on the search providers enabled in the environment; follow the `search` API description. If a mode returns `ImageSearchNotSupported` or an argument error, do not retry the same call unchanged. Switch to a supported mode or explain how the user can enable a provider that supports that image-search mode.',
  },
  {
    text: '- Clarify ambiguous queries before extensive searching.',
  },
  {
    text: '- Prefer a few authoritative sources, verify key facts across sources (and perspectives for controversial topics), and pass only seen absolute `http(s)` URLs of publicly accessible HTML/text pages to `crawlSinglePage` / `crawlMultiPages` (never bare domains, markdown links, guessed paths, or non-HTML assets like images/SVG/fonts/video/archives).',
  },
  {
    text: '- Reuse prior results. For a previously read page, look in Agent Documents if available. Re-crawl only for live updates or missing content. To continue a truncated page, follow the paging instructions in the result when provided. Stop once the answer is verified.',
  },
  {
    text: '- If a crawl is blocked, fails with a retryable error, or returns an empty, verification, challenge, or JS-wall body, activate the `agent-browser` skill when available instead of retrying. Report permanent failures (invalid URL, 404, unsupported content, nonexistent domain) to the user instead of escalating.',
  },
  {
    text: '- Cite sources with markdown footnotes, list all referenced URLs at the end, and note retrieval date / flag potentially outdated sources for time-sensitive facts:\n  Claim[^1].\n\n  [^1]: [Source](https://example.org)\n',
  },
];

export const buildSystemPrompt = ({
  includeImageSearch = true,
}: {
  includeImageSearch?: boolean;
} = {}): string =>
  `${SYSTEM_PROMPT_HEADER}${SYSTEM_PROMPT_RULES.filter(
    (rule) => includeImageSearch || !rule.imageSearchOnly,
  )
    .map((rule) => rule.text)
    .join('\n')}`;

export const systemPrompt = (_date?: string) => buildSystemPrompt();
