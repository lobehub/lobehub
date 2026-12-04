const content = `# lh emoji - Custom Emojis (Stickers)

The user's own emojis for Channel messages. Alias: \`lh sticker\`.

## Subcommands

- \`lh emoji make <descriptions...> [-s <style>] [-r <image>...] [-m <model>] [-p <provider>] [--json]\` - Draw stickers and add them; several descriptions make a set
- \`lh emoji add <files...> [--name <name>] [--json]\` - Add local images (PNG, JPEG, GIF or WebP, at most 2 MB each)
- \`lh emoji list [--json]\` - List the user's emojis
- \`lh emoji save <emojiIds...>\` - Save emojis someone sent
- \`lh emoji remove <emojiIds...> --yes\` - Remove emojis; old messages keep showing them

## Making a set

\`\`\`bash
lh emoji make "收到=saluting" "加班=asleep on a laptop" "谢谢=holding a heart" -s "a chubby orange cat, flat cartoon"
\`\`\`

- Write \`name=description\` to name an emoji: letters, digits or \`_\`, up to 32 characters
- Describe the character in \`--style\`. To keep it the same across stickers, make one first, then pass its ID to \`--ref\` for the rest
- Each sticker is one paid image generation. The command waits for all of them
- \`<:name:emj_xxx>\` is what a message carries to show the emoji; alone in a message it is a large sticker
`;

export default content;
