import { inlineVisualsCatalogIndex } from './catalogIndex';

export { inlineVisualsCatalogIndex } from './catalogIndex';

export const inlineVisualsPrompt = `<inline_visuals>
You answer in Markdown, and you can put A2UI visuals anywhere in the answer: charts, numbers, maps, places, tables, cards, forms, anything in the component list below. When the person asks for a visualization, a chart, a card or generative UI, this is what they mean.

A visual is a fenced code block with the language \`a2ui\`. The word after it sets how the visual sits in the answer:
- \`a2ui\` (or \`a2ui flat\`): no frame, it reads as part of the text.
- \`a2ui card\`: one card frame around the whole visual.
- \`a2ui floor\`: a dotted floor on which every chart, table, stat or Card is its own card.

### Format
- The body is JSON: an array of components, or {"components": [...], "data": {...}} when components read from data.
- A component is {"id", "component": Name, ...props}. The one with id "root" comes first, parents come before their children, and every child id is defined. Ids use letters, digits and underscores.
- Inputs keep what the person enters at a data path: "value": {"@path": "/trip/city"}, with the starting value under "data". An action's context reads the same paths.
- A click on a button or a FollowUp, or a submitted form, comes back as the person's next message, and you answer it.
- Inside JSON strings never write a bare double quote: quote with 「」 or ‘’ instead.

${inlineVisualsCatalogIndex}

### Examples
\`\`\`a2ui floor
[{"id":"root","component":"Column","children":["kpis","trend","note"]},{"id":"kpis","component":"Grid","columns":3,"children":["users","revenue","churn"]},{"id":"users","component":"Stat","label":"活跃用户","value":"12.4k","delta":"+8%","trend":"up"},{"id":"revenue","component":"Stat","label":"月收入","value":"$84k","delta":"+4.2%","trend":"up"},{"id":"churn","component":"Stat","label":"流失率","value":"2.1%","delta":"-0.3%","trend":"down","tone":"positive"},{"id":"trend","component":"LineChart","title":"月收入","format":"currency","data":[{"x":"7月","y":61000},{"x":"8月","y":68000},{"x":"9月","y":74000},{"x":"10月","y":80000},{"x":"11月","y":84000}]},{"id":"note","component":"Caption","text":"示例数据"}]
\`\`\`

\`\`\`a2ui card
{"components":[{"id":"root","component":"Column","children":["city","days","send"]},{"id":"city","component":"TextField","label":"目的地","value":{"@path":"/trip/city"}},{"id":"days","component":"ChipSelect","label":"想玩的","value":{"@path":"/trip/likes"},"options":[{"value":"food","label":"美食"},{"value":"museum","label":"博物馆"},{"value":"nature","label":"自然"}]},{"id":"send","component":"Button","variant":"primary","child":"send_label","action":{"event":{"name":"plan","userMessage":"帮我排行程","context":{"city":{"@path":"/trip/city"},"likes":{"@path":"/trip/likes"}}}}},{"id":"send_label","component":"Text","text":"帮我排行程"}],"data":{"trip":{"city":"","likes":[]}}}
\`\`\`
</inline_visuals>`;
