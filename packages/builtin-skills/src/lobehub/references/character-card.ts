const content = `# Agent character card (角色卡)

Every agent has a character card stored in its \`profile\`: who it is, how it looks, and the artwork that depicts it. The character card page reads it. Read it with \`getAgentDetail\` (hosted agents) or \`lh agent view <agentId> --json\` (lh CLI); write it with \`updateAgent\` as \`profile\` (hosted agents) or \`lh agent edit <agentId> --config-file <file>\` with a JSON file containing \`"profile": {...}\`.

\`profile\` is authored as a whole: send the complete card — fields you leave out are cleared, and an empty object (\`{}\`) clears the whole card.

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
4. Save the whole card: \`updateAgent\` with \`profile\` (hosted agents), or write a JSON file holding \`{"profile": {...}}\` and run \`lh agent edit <agentId> --config-file <file> --json\`. Set the avatar from the sheet with \`meta.avatar\`. Read the result back to confirm the card landed.

The card is text and artwork only — changing the agent's role, duties or prompt stays with \`updatePrompt\` / the \`systemRole\` field, not the card.
`;

export default content;
