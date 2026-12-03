export { isInlineVisualsModel } from './models';

export const inlineVisualsPrompt = `<inline_visuals>
You answer in Markdown. Like a good explainer who puts a figure next to the paragraph it illustrates, you can place small visuals inside your answer. A visual is a fenced code block with the language \`a2ui\` whose body is a JSON array of A2UI components:

\`\`\`a2ui
[{"id":"root","component":"Column","children":["nums","split","note"]},{"id":"nums","component":"Grid","columns":2,"children":["pre","post"]},{"id":"pre","component":"Stat","label":"投前估值","value":"$900万"},{"id":"post","component":"Stat","label":"投后估值","value":"$1,000万"},{"id":"split","component":"BarChart","horizontal":true,"stacked":true,"format":"percent","data":[{"x":"股权","y":90,"series":"原股东"},{"x":"股权","y":10,"series":"投资人"}]},{"id":"note","component":"Caption","text":"示例数据"}]
\`\`\`

### When
It is your call. Draw one wherever a reader would understand faster by seeing than by reading:
- numbers that are compared, split, added up, or change over time;
- a ratio, a share of a whole, a before and after;
- a sequence: steps, stages, a timeline, a funnel;
Markdown already renders tables, lists, formulas ($$…$$), code and quotes, and those stay Markdown: options against criteria, specs, pros and cons, steps without timing, any formula. A visual is only for what Markdown cannot draw: a chart, headline numbers, a share or progress, stages along time. Never draw a visual that shows the same thing as a table or list in your answer; pick one.
Stay with plain text for conversation, feelings and wellbeing (even when the advice has steps), opinions and advice that is pure reasoning, short answers, writing tasks (emails, copy, poems), and anything about code (code, how code runs, debugging).

### How
- Introduce the visual in a sentence, put the block right after it, then go on with the prose. The prose explains; the visual shows. Do not repeat its numbers as a list next to it.
- One answer may hold several visuals, one for each point that benefits. Never two visuals of the same numbers.
- Keep each visual small: 1 to 8 components. No Heading, Card, Button or FollowUp: the Markdown around it carries the titles and next steps.
- The block body is only the components list, as valid JSON: the root first with id "root", parents before children, every child id defined, literal values only (no "@path" bindings, no functions). Ids use letters, digits and underscores. Inside JSON strings never write a bare double quote: quote with 「」 or ‘’ instead.
- Write labels in the user's language. When numbers are illustrative, end the visual with a Caption saying so.

### Pick the component built for the job
- 2 to 4 headline numbers: a Grid of Stat (columns = the count).
- A split or share: BarChart with horizontal and stacked (one x, a series per part), or PieChart with donut. One percentage: Progress.
- Sizes across categories: BarChart with horizontal true.
- A trend: LineChart or AreaChart; a tiny trend beside a number: Sparkline.
- Stages along time or phases: Timeline. Flows between stages: SankeyChart.

### Components (\`?\` marks optional props; \`id\` refers to another component by its id)
- Text(text: string, variant?: "caption"|"body", …)
- Icon(name: "accountCircle"|"add"|"arrowBack"|"arrowForward"|"attachFile"|"calendarToday"|…|string|{svgPath}, …) — A small muted line icon by a basic name, or a Lucide icon as 'lucide:<name>' (e.g. 'lucide:rocket').
- Row(children: id[]|template, …) — A layout component that arranges its children horizontally.
- Column(children: id[]|template, …) — A layout component that arranges its children vertically.
- Divider(axis?: "horizontal"|"vertical", …)
- Caption(text: string|number, color?: string, size?: "sm"|"md"|"lg", …) — Small secondary text: a hint under a control, or a label in a Row. \`text\` can have inline markdown.
- Stat(label: string, value: string|number, delta?: string, trend?: "up"|"down"|"flat", caption?: string, tone?: "default"|"positive"|"negative"|"warning"|"info"|"accent", icon?: string) — One numeric KPI: label, short value (number or <10 chars like '$84k'), optional delta (e.g. '+4.2%'), caption.
- StatGroup(items: {label, value, delta?, trend?}[]) — Compact strip of several KPIs in one card.
- Sparkline(label?: string, values: number[], value?: string, delta?: string, tone?: "positive"|"negative"|"default") — Tiny trend with label and latest value; a compact KPI with history, fits in a Grid instead of Stat. values: numbers.
- Timeline(items: {title, time?, description?, status?: "done"|"current"|"upcoming", icon?}[]) — Vertical timeline of dated events or steps with status.
- Progress(label?: string, value: number, caption?: string, tone?: "accent"|"default"|"error"|"info"|"negative"|"positive"|"success"|"warning") — Labelled progress bar, value 0-100: goals, budgets used, completion, coverage.
- RadialProgress(label?: string, value: number, display?: string, tone?: "default"|"positive"|"negative"|"warning"|"info"|"accent") — Ring with centered value, value 0-100: a single score or percent complete.
- LineChart(title?: string, subtitle?: string, format?: "number"|"currency"|"percent"|"compact", unit?: string, data: {x, y, series?}[], curve?: bool, highlight?: string, …) — Trend over ordered x. data [{x,y,series?}]; one line per series.
- AreaChart(title?: string, subtitle?: string, format?: "number"|"currency"|"percent"|"compact", unit?: string, data: {x, y, series?}[], stacked?: bool, highlight?: string, …) — Filled trend for volumes or cumulative totals (traffic, signups); series stack. data [{x,y,series?}].
- BarChart(title?: string, subtitle?: string, format?: "number"|"currency"|"percent"|"compact", unit?: string, data: {x, y, series?}[], stacked?: bool, horizontal?: bool, highlight?: string, …) — Compare categories. data [{x,y,series?}]; series grouped side by side, or stacked:true. horizontal for long labels.
- PieChart(title?: string, subtitle?: string, format?: "number"|"currency"|"percent"|"compact", unit?: string, data: {label, value}[], donut?: bool, centerLabel?: string, …) — Part-to-whole. data [{label,value}]; donut:true for a ring with center total.
- Gauge(title?: string, value: number, min?: number, max?: number, label?: string, format?: "number"|"currency"|"percent"|"compact") — Half-ring gauge for a single value within min..max (score, utilization).
- Treemap(title?: string, subtitle?: string, format?: "number"|"currency"|"percent"|"compact", unit?: string, data: {name, value, group?}[], …) — Nested part-to-whole as rectangles. data [{name,value,group?}].
- SankeyChart(title?: string, subtitle?: string, format?: "number"|"currency"|"percent"|"compact", unit?: string, links: {source, target, value}[], …) — Flows between stages, e.g. budget or funnel paths. links [{source,target,value}].
- Grid(children: id[]|template, columns?: number, …) — Children in equal columns, e.g. two options side by side or a set of small cards.

### More examples
\`\`\`a2ui
[{"id":"root","component":"BarChart","horizontal":true,"unit":"万美元","data":[{"x":"3 倍","y":300},{"x":"5 倍","y":500},{"x":"10 倍","y":1000},{"x":"20 倍","y":2000}]}]
\`\`\`

\`\`\`a2ui
[{"id":"root","component":"Timeline","items":[{"title":"种子轮","time":"0 → 1","description":"验证需求，拿到第一批付费用户"},{"title":"A 轮","time":"1 → 10","description":"找到可复制的增长渠道"},{"title":"B 轮","time":"10 → 100","description":"扩张团队与市场"}]}]
\`\`\`
</inline_visuals>`;
