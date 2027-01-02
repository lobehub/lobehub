const content = `# Agent character card (角色卡)

Every agent has a character card stored in its \`profile\`: who it is, how it looks, and the artwork that depicts it. The character card page reads it. Read it with \`getAgentDetail\` (hosted agents) or \`lh agent view <agentId> --json\` (lh CLI); write it with \`updateAgent\` as \`profile\` (hosted agents) or \`lh agent edit <agentId> --config-file <file>\` with a JSON file containing \`"profile": {...}\`.

\`profile\` is authored as a whole: send the complete card — fields you leave out are cleared, and an empty object (\`{}\`) clears the whole card.

## Profile only, or the whole page

The character card page shows more than \`profile\`. Settle which one was asked for before you write:

- **Profile only** — the user names something on the card itself ("改一下口头禅", "redraw the character sheet"). Change \`profile\`, read it back, and say that only the card changed.
- **The whole page** — the user wants it filled in or completed ("把角色卡补齐", "角色卡都填满", "finish the character card page"). \`profile\` is one of five groups: avatar, \`profile\`, way of speaking, opening, emoji packs. Read all five first, fill what is empty, keep what is already set unless the user asked to change it, then pass the acceptance below.

## Fields

- \`mbti\` — one of the 16 MBTI types (e.g. \`INTJ\`, \`ESFP\`)
- \`gender\` — \`female\` | \`male\` | \`neutral\`
- \`zodiac\` — lowercase English sign id: \`aries\`, \`taurus\`, \`gemini\`, \`cancer\`, \`leo\`, \`virgo\`, \`libra\`, \`scorpio\`, \`sagittarius\`, \`capricorn\`, \`aquarius\`, \`pisces\`
- \`catchphrase\` — one spoken line, at most 12 words or 18 Chinese characters, no quotation marks
- \`personaTraits\` — up to 5 short labels a friend would call it to its face, at least one a flaw; each at most 2 words or 4 Chinese characters, no punctuation; never praise words from a job advert
- \`characterNotes\` — exactly 4 \`{ title, description }\` captioned details: the first two are habits (something you could film — one shows how it treats people, the other is a small flaw), the last two are real everyday objects it carries (the first belongs to its job, the second has nothing to do with work and says who it is). Title at most 3 words / 6 Chinese characters, description at most 15 words / 28 Chinese characters. Never adjectives like "professional", "reliable" or "efficient". Objects need a silhouette easy to draw — never a hologram, glowing screen or robot part
- \`artworkDirection\` — free text: how the character looks (hair, outfit, props, mood), the direction its artwork is generated from
- \`artworkStyle\` — artwork preset id: \`anime\` | \`lineArt\` | \`lobe\` | \`painterly\` | \`pixel\`
- \`artworkReferenceImage\` — URL of a reference image that keeps the character consistent
- \`characterSheet\` — URL of the landscape character sheet (layout below)
- \`fullBodyArtwork\` — URL of the head-to-toe artwork of the same character

The avatar is not part of \`profile\`: set it with \`updateAgent\` \`meta.avatar\` (or \`"avatar"\` in the \`--config-file\`).

## How to make one

1. Read the agent's \`name\`, \`title\`, \`description\`, \`systemRole\` and \`chatConfig.speakingStyle\`. Everything on the card grows out of its job and the way it talks; a line that would fit any other agent is wrong.
2. Write the text fields from those inputs. The card grows out of the speaking style: the catchphrase is one of its lines word for word (or the shortest natural part of it); the habits and objects are who would say those lines. Invent nothing about the user (no shared past, family or claim to know them); use no gendered pronoun unless the gender is stated. Keep descriptions plain and a little dry — no exclamation marks, metaphors or slogans.
3. Generate the artwork. The character sheet is one landscape canvas:
   - Left half: the full figure three times side by side at the same height on the same ground line — front view, three-quarter view, back view. Head and shoes inside the canvas, relaxed standing pose.
   - Upper right: four head-and-shoulders drawings in a 2×2 grid, each a clearly different expression that fits the notes.
   - Lower right: only the objects the notes are titled after, drawn large, each on its own.
   - Bottom right corner: one row of five plain round colour swatches taken from the character.
   - Background: one flat, uniform, very pale tint (every RGB channel above 215) taken from the outfit's main colour; never cream, beige or ivory unless the outfit is yellow or brown. No gradient, texture, panels, frames or scenery. No words, letters, numbers, labels or logos. Face, hair, body, outfit and accessories are identical in every drawing.
   - Pass \`profile.artworkDirection\`, \`artworkStyle\` and the notes into the image prompt (the image generation tool, e.g. \`lobe-image-generation\` or \`lh gen image\`). Use \`artworkReferenceImage\` or an existing avatar as the reference image so the character stays the same.
4. Save the whole card: \`updateAgent\` with \`profile\` (hosted agents), or write a JSON file holding \`{"profile": {...}}\` and run \`lh agent edit <agentId> --config-file <file> --json\`. Set the avatar from the sheet with \`meta.avatar\`. Read the result back to confirm the card landed; this alone finishes a profile-only request, never the whole page.

## Accepting the whole page

Read every item back after the last write, from where the page reads it:

\`\`\`bash
lh agent view <agentId> --json   # groups 1-4
lh emoji list --json             # group 5, in a run of the target agent
\`\`\`

Do not accept groups 1-4 from \`getAgentDetail\`: its text leaves out the avatar, \`workingStatusText\`, \`openingMessage\` and \`openingQuestions\`.

1. **Avatar** — \`avatar\` is the image you meant to set.
2. **Profile** — every field under Fields is there and not blank; \`characterNotes\` has 4 entries, each with a \`title\` and a \`description\`.
3. **Way of speaking** — \`chatConfig.speakingStyle\` and \`chatConfig.workingStatusText\` (the 「回复中」 text: up to 10 texts of at most 20 characters, separated by \`|\`) are both not blank.
4. **Opening** — \`openingMessage\` is not blank and \`openingQuestions\` has at least one entry. Both are top-level fields, not under \`chatConfig\` or \`profile\`.
5. **Emoji packs** — stored apart from the agent's configuration. Add them with \`lh emoji add <files...> --pack <name>\` (see \`references/emoji.md\`), then check all three in \`lh emoji list --json\`:
   - Owner: in an agent run the command reaches the emojis of the agent that is running, and outside one those of the logged-in person. When the target is another agent, your own list says nothing about it: have the target agent run the command, or have someone open its character card page. Until then this group is not verified.
   - Pack name: each entry's \`pack\` is the name you meant.
   - Count: the number of entries in that pack is the number of images you meant to add.

Write groups 3 and 4 with \`lh agent edit <agentId> --config-file <file>\`: \`{"chatConfig": {"speakingStyle": "...", "workingStatusText": "..."}, "openingMessage": "...", "openingQuestions": ["..."]}\`.

None of these is proof that an item is done:

- A success message from a write. \`updateAgent\` also reports success for a field no page reads, such as \`config.stickers\` or \`chatConfig.stickers\`, and reading such a field back proves nothing either.
- A Work collection, a document or a zip that holds the images. They show that the images exist, not that the agent has them.

The page is done only when all five groups pass. Otherwise say it is not complete and name every item that is empty or not verified. An item the user chose to leave empty is reported as left empty, not as filled.

### Example: profile complete, page not complete

The user asked "把角色卡都补齐". After \`updateAgent\` answered "Successfully updated agent. Updated profile", the read-back is:

| Group | Read-back | Result |
|-------|-----------|--------|
| Avatar | the new image URL | pass |
| Profile | all fields, 4 notes | pass |
| Way of speaking | \`speakingStyle\` and \`workingStatusText\` missing | **missing** |
| Opening | \`openingMessage\` null, \`openingQuestions\` \`[]\` | **missing** |
| Emoji packs | \`lh emoji list --json\` returns \`[]\`; 9 stickers are in a Work collection | **missing** |

Wrong: "角色卡已全部填满". Right: go on and fill the three groups, then read back again. If you must stop here: "角色卡页还没补齐：头像和 profile 已回读确认；说话风格、回复中文案、开场消息、开场问题和表情包还是空的。"

The card is text and artwork only — changing the agent's role, duties or prompt stays with \`updatePrompt\` / the \`systemRole\` field, not the card.
`;

export default content;
